[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$SubscriptionId,
    [Parameter(Mandatory = $true)]
    [string]$ResourceGroup,
    [Parameter(Mandatory = $true)]
    [string]$ParameterFile,
    [switch]$Apply
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$parameterPath = (Resolve-Path -LiteralPath $ParameterFile).Path
$settings = Get-Content -LiteralPath $parameterPath -Raw | ConvertFrom-Json
$catalog = Get-Content -LiteralPath (Join-Path $root 'config\routes.json') -Raw | ConvertFrom-Json
$apimName = $settings.parameters.apimName.value
$backends = $settings.parameters.backends.value

if ([string]::IsNullOrWhiteSpace($apimName) -or $apimName -like 'REPLACE*') {
    throw 'Provide real APIM and backend settings in a private *.parameters.local.json file.'
}

foreach ($resource in $catalog.resources | Where-Object { $_.serving }) {
    $config = $backends.($resource.id)
    if ([string]::IsNullOrWhiteSpace($config.resourceName) -or $config.resourceName -like 'REPLACE*') {
        throw "Replace the resourceName for $($resource.id)."
    }
    $uri = [Uri]$config.endpoint
    $allowedHosts = @("$($config.resourceName).openai.azure.com", "$($config.resourceName).services.ai.azure.com")
    if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or
        $uri.Host -notin $allowedHosts -or $uri.Port -ne 443 -or
        $uri.AbsolutePath.TrimEnd('/') -ne '' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo) {
        throw "Endpoint for $($resource.id) must be its Azure public-cloud HTTPS origin, without credentials, paths or query parameters."
    }
}

Push-Location $root
try {
    python -m lab.render --check
    if ($LASTEXITCODE -ne 0) { throw 'Regenerate and validate the APIM policy before deployment.' }
} finally {
    Pop-Location
}

function Invoke-AzJson {
    param([string[]]$Arguments)
    $result = & az @Arguments --only-show-errors --output json
    if ($LASTEXITCODE -ne 0) { throw "Azure CLI preflight failed: $($Arguments[0]) $($Arguments[1]). No deployment was started." }
    return (($result -join "`n") | ConvertFrom-Json)
}

$apim = Invoke-AzJson -Arguments @('apim', 'show', '--name', $apimName, '--resource-group', $ResourceGroup, '--subscription', $SubscriptionId)
if ($apim.sku.name -eq 'Consumption') { throw 'APIM Consumption does not support the required backend circuit breakers.' }
if ($apim.PSObject.Properties.Name -notcontains 'identity' -or $null -eq $apim.identity -or
    $apim.identity.PSObject.Properties.Name -notcontains 'principalId' -or
    [string]::IsNullOrWhiteSpace($apim.identity.principalId)) {
    throw 'Enable the APIM system-assigned managed identity before running this script.'
}

foreach ($resource in $catalog.resources | Where-Object { $_.serving }) {
    $config = $backends.($resource.id)
    $account = Invoke-AzJson -Arguments @('cognitiveservices', 'account', 'show', '--name', $config.resourceName, '--resource-group', $ResourceGroup, '--subscription', $SubscriptionId)
    if ($account.kind -ne $resource.kind -or $account.location -ne $resource.region) {
        throw "$($resource.id) does not match the catalog kind/region. Review and intentionally update the catalog if using a different topology."
    }
    $deployed = @(Invoke-AzJson -Arguments @('cognitiveservices', 'account', 'deployment', 'list', '--name', $config.resourceName, '--resource-group', $ResourceGroup, '--subscription', $SubscriptionId))
    $required = @(
        foreach ($route in $catalog.routes) {
            $targets = @($route.backend)
            if ($route.mode -eq 'pool') { $targets = @($catalog.pool.members | ForEach-Object { $_.backend }) }
            if ($resource.id -in $targets) {
                $route.deployment
                if ($route.mode -eq 'deployment') { $route.fallback_deployment }
            }
        }
    ) | Select-Object -Unique
    $names = @($deployed | ForEach-Object { $_.name })
    foreach ($deployment in $required) {
        if ($deployment -notin $names) { throw "Missing deployment '$deployment' on $($resource.id). No replacement model will be selected automatically." }
    }
}

$arguments = @(
    'deployment', 'group', 'what-if',
    '--name', 'heterogeneous-model-routing',
    '--subscription', $SubscriptionId,
    '--resource-group', $ResourceGroup,
    '--template-file', (Join-Path $root 'infra\main.bicep'),
    '--parameters', "@$parameterPath",
    '--mode', 'Incremental'
)
if ($Apply) {
    $arguments[2] = 'create'
    Write-Warning 'Applying APIM API, backend, policy and scoped RBAC changes. Existing resources with these gateway IDs will be updated.'
} else {
    Write-Output 'Preview only. Re-run with -Apply only after reviewing the what-if result.'
}
& az @arguments
if ($LASTEXITCODE -ne 0) { throw 'The Azure deployment command failed.' }
