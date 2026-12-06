targetScope = 'resourceGroup'

@export()
type ModelDeployment = {
  backend: 'foundry1' | 'foundry2' | 'foundry3' | 'foundry4' | 'foundry6' | 'foundry7'
  @minLength(1)
  deploymentName: string
  @minLength(1)
  modelName: string
  @minLength(1)
  modelVersion: string
  sku: 'GlobalStandard' | 'Standard' | 'DataZoneStandard' | 'ProvisionedManaged' | 'GlobalProvisionedManaged' | 'DataZoneProvisionedManaged'
  @minValue(1)
  capacity: int
}

param accountName string

@description('Explicitly reviewed model deployment specifications; never infer versions, quota, SKU, or capacity from an alias.')
param models ModelDeployment[]

resource account 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: accountName
}

resource deployments 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = [for model in models: {
  parent: account
  name: model.deploymentName
  sku: {
    name: model.sku
    capacity: model.capacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: model.modelName
      version: model.modelVersion
    }
    versionUpgradeOption: 'NoAutoUpgrade'
  }
}]
