targetScope = 'resourceGroup'

@description('Existing APIM instance in this resource group with a system-assigned managed identity. Do not use Consumption SKU.')
param apimName string

type Backend = {
  resourceName: string
  endpoint: string
}

@description('Existing Azure AI / OpenAI accounts in this resource group. Endpoints are HTTPS origins without /openai/v1. No secrets.')
param backends {
  foundry1: Backend
  foundry2: Backend
  foundry3: Backend
  foundry4: Backend
  foundry6: Backend
  foundry7: Backend
}

var catalog = loadJsonContent('../config/routes.json')
var serving = filter(catalog.resources, resource => resource.serving)
var memberIds = map(catalog.pool.members, member => member.backend)
var openAiUserRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')

resource apim 'Microsoft.ApiManagement/service@2024-05-01' existing = {
  name: apimName
}

resource accounts 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = [for backend in serving: {
  name: backends[backend.id].resourceName
}]

resource inferenceRoles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (backend, index) in serving: {
  name: guid(accounts[index].id, apim.id, openAiUserRole)
  scope: accounts[index]
  properties: {
    principalId: apim.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: openAiUserRole
  }
}]

resource singleBackends 'Microsoft.ApiManagement/service/backends@2024-05-01' = [for backend in serving: {
  parent: apim
  name: backend.id
  properties: union({
    type: 'Single'
    title: backend.id
    description: '${backend.kind} in ${backend.region}; managed-identity inference.'
    protocol: 'http'
    url: uri(backends[backend.id].endpoint, '/openai/v1')
    tls: {
      validateCertificateChain: true
      validateCertificateName: true
    }
  }, contains(memberIds, backend.id) ? {
    circuitBreaker: {
      rules: [
        {
          name: 'throttling'
          failureCondition: {
            count: 1
            interval: 'PT1M'
            statusCodeRanges: [
              {
                min: 429
                max: 429
              }
            ]
          }
          tripDuration: 'PT${catalog.pool.trip_seconds}S'
          acceptRetryAfter: true
        }
      ]
    }
  } : {})
}]

resource pool 'Microsoft.ApiManagement/service/backends@2024-05-01' = {
  parent: apim
  name: catalog.pool.id
  properties: {
    type: 'Pool'
    description: 'Priority failover: route to secondary only while the primary circuit is open.'
    pool: {
      services: [for member in catalog.pool.members: {
        id: resourceId('Microsoft.ApiManagement/service/backends', apimName, member.backend)
        priority: member.priority
        weight: 1
      }]
    }
  }
  dependsOn: [
    singleBackends
  ]
}

resource api 'Microsoft.ApiManagement/service/apis@2024-05-01' = {
  parent: apim
  name: catalog.api.id
  properties: {
    displayName: 'Heterogeneous Multi-Model Routing Gateway'
    path: catalog.api.path
    protocols: [
      'https'
    ]
    subscriptionRequired: true
    format: 'openapi+json'
    value: loadTextContent('../openapi.json')
  }
}

resource policy 'Microsoft.ApiManagement/service/apis/policies@2024-05-01' = {
  parent: api
  name: 'policy'
  properties: {
    format: 'rawxml'
    value: loadTextContent('../policies/policy.xml')
  }
  dependsOn: [
    singleBackends
    pool
    inferenceRoles
  ]
}

output gatewayBaseUrl string = '${apim.properties.gatewayUrl}/${catalog.api.path}'
output apiResourceId string = api.id
output managedIdentityPrincipalId string = apim.identity.principalId
