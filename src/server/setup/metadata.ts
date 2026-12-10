import type { Plugin } from "@opencode/plugin";

export interface ResolvedMetadata {
  providerPackage?: string;
  modelPackage?: string;
  canonical?: string;
}

interface ProviderEntry {
  package?: string;
  canonical?: string;
}

type ProviderMetadataIndex = Map<string, ProviderEntry>;
type ModelMetadataIndex = Map<string, Map<string, string>>;

export class MetadataSnapshot {
  private readonly providers: ProviderMetadataIndex;
  private readonly models: ModelMetadataIndex;

  private constructor(providers: ProviderMetadataIndex, models: ModelMetadataIndex) {
    this.providers = providers;
    this.models = models;
  }

  static async create(context: Plugin.Context): Promise<MetadataSnapshot> {
    return new MetadataSnapshot(await loadProviderMetadata(context), await loadModelMetadata(context));
  }

  resolve(providerID: string, modelID: string): ResolvedMetadata {
    const provider = this.providers.get(providerID);
    return {
      providerPackage: provider?.package,
      modelPackage: this.models.get(providerID)?.get(modelID),
      canonical: provider?.canonical,
    };
  }
}

async function loadProviderMetadata(context: Plugin.Context): Promise<ProviderMetadataIndex> {
  const metadata: ProviderMetadataIndex = new Map();
  try {
    const { data } = await context.provider.list();
    for (const provider of data) {
      metadata.set(provider.id, {
        package: provider.package,
        canonical: provider.canonical,
      });
    }
  } catch {
    // A failed listing leaves the index empty and classification falls back.
  }
  return metadata;
}

async function loadModelMetadata(context: Plugin.Context): Promise<ModelMetadataIndex> {
  const metadata: ModelMetadataIndex = new Map();
  try {
    const { data } = await context.model.list();
    for (const model of data) {
      const modelPackage = model.package;
      if (modelPackage !== undefined) {
        const providerModels = metadata.get(model.providerID) ?? new Map<string, string>();
        providerModels.set(model.id, modelPackage);
        metadata.set(model.providerID, providerModels);
      }
    }
  } catch {
    // A failed listing leaves the index empty and classification falls back.
  }
  return metadata;
}
