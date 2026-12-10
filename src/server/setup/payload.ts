import type { CaptureData } from "@contextio/core";

import { CaptureAssembler } from "@/capture";
import type { SessionClassifier } from "@/classify";
import type { CompletedObservation } from "@/pairing";
import type { PrivacyMode } from "@/privacy";

import type { MetadataSnapshot } from "./metadata";

export class CapturePayloadBuilder {
  private readonly privacy: PrivacyMode;
  private readonly classifier: SessionClassifier;
  private readonly metadata: MetadataSnapshot;
  private readonly assembler: CaptureAssembler;

  constructor(privacy: PrivacyMode, classifier: SessionClassifier, metadata: MetadataSnapshot) {
    this.privacy = privacy;
    this.classifier = classifier;
    this.metadata = metadata;
    this.assembler = CaptureAssembler.create();
  }

  build(observation: CompletedObservation): CaptureData {
    const { providerID, id } = observation.metadata.model;
    const resolved = this.metadata.resolve(providerID, id);
    return this.assembler.assemble(observation, {
      privacy: this.privacy,
      classifier: this.classifier,
      providerPackage: resolved.providerPackage,
      modelPackage: resolved.modelPackage,
      canonical: resolved.canonical,
    });
  }
}
