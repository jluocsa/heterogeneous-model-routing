targetScope = 'resourceGroup'

import { ModelDeployment } from './models.bicep'

@minLength(3)
@maxLength(20)
@description('Lower-case alphanumeric/hyphen prefix for new, dedicated non-production gateway resources.')
param namePrefix string

@description('Operator-controlled email address for Azure API Management.')
param publisherEmail string

param publisherName string = 'Heterogeneous Model Routing Gateway'

@description('Azure region for API Management (choose close to primary client traffic).')
param apimLocation string = resourceGroup().location

@description('No model deployments are created by default. Supply explicit backend, deploymentName, modelName, modelVersion, sku, and capacity. PTU deployments incur ongoing charges.')
param models ModelDeployment[] = []

var catalog = loadJsonContent('../config/routes.json')
var suffix = uniqueString(resourceGroup().id, namePrefix)
var names = toObject(catalog.resources, resource => resource.id, resource => '${namePrefix}-${resource.id}-${suffix}')

resource apim 'Microsoft.ApiManagement/service@2024-05-01' = {
  name: '${namePrefix}-apim-${suffix}'
  location: apimLocation
  sku: {
    name: 'Developer'
    capacity: 1
  }
  identity: {
    type: 'SystemAssigned'
  }
  tags: {
    environment: 'lab'
    purpose: 'heterogeneous-model-routing'
  }
  properties: {
    publisherEmail: publisherEmail
    publisherName: publisherName
    publicNetworkAccess: 'Enabled'
    virtualNetworkType: 'None'
    customProperties: {
      'Microsoft.WindowsAzure.ApiManagement.Gateway.Security.Protocols.Tls10': 'false'
      'Microsoft.WindowsAzure.ApiManagement.Gateway.Security.Protocols.Tls11': 'false'
      'Microsoft.WindowsAzure.ApiManagement.Gateway.Security.Backend.Protocols.Tls10': 'false'
      'Microsoft.WindowsAzure.ApiManagement.Gateway.Security.Backend.Protocols.Tls11': 'false'
    }
  }
}

resource accounts 'Microsoft.CognitiveServices/accounts@2024-10-01' = [for resource in catalog.resources: {
  name: names[resource.id]
  location: resource.region
  kind: resource.kind
  sku: {
    name: 'S0'
  }
  identity: {
    type: 'SystemAssigned'
  }
  tags: {
    environment: 'lab'
    catalogId: resource.id
  }
  properties: {
    customSubDomainName: names[resource.id]
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
  }
}]

module deployments './models.bicep' = [for (resource, index) in catalog.resources: if (resource.serving && !empty(filter(models, model => model.backend == resource.id))) {
  name: '${resource.id}-model-deployments'
  params: {
    accountName: accounts[index].name
    models: filter(models, model => model.backend == resource.id)
  }
}]

output gatewayParameters object = {
  '$schema': 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'
  contentVersion: '1.0.0.0'
  parameters: {
    apimName: {
      value: apim.name
    }
    backends: {
      value: toObject(filter(catalog.resources, resource => resource.serving), resource => resource.id, resource => {
        resourceName: names[resource.id]
        endpoint: 'https://${names[resource.id]}.openai.azure.com'
      })
    }
  }
}

output discoveryOnlyAccount string = names.foundry5
output discoveryConnectionNotice string = 'foundry5 -> foundry4 discovery metadata is intentionally excluded from APIM inference routing and receives no Cognitive Services OpenAI User role assignment.'
