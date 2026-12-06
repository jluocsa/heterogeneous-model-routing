$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$global:RoutingDeployTestState = @{
    Catalog = (Get-Content -LiteralPath (Join-Path $root 'config\routes.json') -Raw | ConvertFrom-Json)
    Calls = (New-Object 'System.Collections.Generic.List[string]')
    Mode = 'normal'
}
$parameterPath = Join-Path ([System.IO.Path]::GetTempPath()) ("hmr-deploy-test-{0}.parameters.local.json" -f [Guid]::NewGuid().ToString('N'))
$settings = @{
    parameters = @{
        apimName = @{ value = 'test-routing-apim' }
        backends = @{ value = @{} }
    }
}
foreach ($resource in $global:RoutingDeployTestState.Catalog.resources | Where-Object { $_.serving }) {
    $settings.parameters.backends.value[$resource.id] = @{
        resourceName = "test-$($resource.id)"
        endpoint = "https://test-$($resource.id).openai.azure.com"
    }
}

# The shadow function never delegates to the real Azure CLI.
function global:az {
    $state = $global:RoutingDeployTestState
    $arguments = @($args)
    $state.Calls.Add(($arguments -join ' '))
    $global:LASTEXITCODE = 0
    if ($state.Mode -eq 'cli-failure') {
        $global:LASTEXITCODE = 1
        return
    }
    if ($arguments[0] -eq 'apim' -and $arguments[1] -eq 'show') {
        $sku = 'Developer'
        if ($state.Mode -eq 'consumption') { $sku = 'Consumption' }
        $result = @{ sku = @{ name = $sku }; identity = @{ principalId = '11111111-1111-1111-1111-111111111111' } }
        if ($state.Mode -eq 'no-identity') { $result.identity = $null }
        return ($result | ConvertTo-Json -Depth 5 -Compress)
    }
    if ($arguments[0] -eq 'cognitiveservices' -and $arguments[1] -eq 'account') {
        $nameIndex = [Array]::IndexOf($arguments, '--name')
        if ($nameIndex -lt 0) { throw 'The preflight did not specify an account name.' }
        $name = $arguments[$nameIndex + 1]
        $resource = $state.Catalog.resources | Where-Object { "test-$($_.id)" -eq $name }
        if ($null -eq $resource) { throw "Unexpected account in mocked CLI: $name" }
        if ($arguments[2] -eq 'show') {
            $region = $resource.region
            if ($state.Mode -eq 'wrong-region') { $region = 'westeurope' }
            return (@{ kind = $resource.kind; location = $region } | ConvertTo-Json -Compress)
        }
        if ($arguments[2] -eq 'deployment' -and $arguments[3] -eq 'list') {
            $deployments = @(
                foreach ($route in $state.Catalog.routes) {
                    $targets = @($route.backend)
                    if ($route.mode -eq 'pool') { $targets = @($state.Catalog.pool.members | ForEach-Object { $_.backend }) }
                    if ($resource.id -in $targets) {
                        @{ name = $route.deployment }
                        if ($route.mode -eq 'deployment') { @{ name = $route.fallback_deployment } }
                    }
                }
            )
            if ($state.Mode -eq 'missing-model') { $deployments = @() }
            return (ConvertTo-Json -InputObject $deployments -Depth 5 -Compress)
        }
    }
    if ($arguments[0] -eq 'deployment' -and $arguments[1] -eq 'group' -and $arguments[2] -in @('what-if', 'create')) {
        return '{"mocked":true,"azureContacted":false}'
    }
    throw "Unrecognized command intercepted by the test: $($arguments -join ' ')"
}

function Assert-Case {
    param([string]$Name, [string]$Mode, [string]$ExpectedError = '', [switch]$Apply)
    $state = $global:RoutingDeployTestState
    $state.Mode = $Mode
    $state.Calls.Clear()
    $settings | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $parameterPath -Encoding UTF8
    $caught = ''
    try {
        & (Join-Path $root 'scripts\Deploy-Lab.ps1') `
            -SubscriptionId '00000000-0000-0000-0000-000000000000' `
            -ResourceGroup 'test-only-rg' -ParameterFile $parameterPath -Apply:$Apply | Out-Null
    } catch {
        $caught = $_.Exception.Message
    }
    $deploymentCalls = @($state.Calls | Where-Object { $_ -like 'deployment group *' })
    if ($ExpectedError) {
        if (-not $caught.Contains($ExpectedError)) { throw "$Name expected '$ExpectedError', got '$caught'." }
        if ($deploymentCalls.Count -ne 0) { throw "$Name must stop before any deployment command." }
    } else {
        if ($caught) { throw "$Name failed unexpectedly: $caught" }
        $expectedCommand = 'deployment group what-if *'
        if ($Apply) { $expectedCommand = 'deployment group create *' }
        if ($deploymentCalls.Count -ne 1 -or $deploymentCalls[0] -notlike $expectedCommand) {
            throw "$Name used the wrong deployment mode."
        }
    }
    Write-Output "PASS: $Name (Azure CLI fully mocked)"
}

try {
    Assert-Case -Name 'Preview is the default' -Mode 'normal'
    Assert-Case -Name 'Apply is explicit' -Mode 'normal' -Apply
    Assert-Case -Name 'Consumption is rejected' -Mode 'consumption' -ExpectedError 'Consumption'
    Assert-Case -Name 'Missing identity is rejected clearly' -Mode 'no-identity' -ExpectedError 'system-assigned managed identity'
    Assert-Case -Name 'Wrong region is rejected' -Mode 'wrong-region' -ExpectedError 'kind/region'
    Assert-Case -Name 'Missing model is rejected' -Mode 'missing-model' -ExpectedError 'Missing deployment'
    Assert-Case -Name 'CLI failure stops deployment' -Mode 'cli-failure' -ExpectedError 'Azure CLI preflight failed'
    $settings.parameters.apimName.value = 'REPLACE_WITH_YOUR_APIM'
    Assert-Case -Name 'Placeholders fail before Azure checks' -Mode 'normal' -ExpectedError 'Provide real APIM'
    if ($global:RoutingDeployTestState.Calls.Count -ne 0) { throw 'Placeholders must be rejected without contacting Azure.' }
    Write-Output '8 deployment-wrapper checks passed; no real Azure CLI commands were executed.'
} finally {
    if (Test-Path -LiteralPath $parameterPath) { Remove-Item -LiteralPath $parameterPath }
}
exit 0
