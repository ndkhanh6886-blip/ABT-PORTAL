import { factoryRoute } from "@/factory/http";
import {
  deleteSynthesisProgram,
  getOligoNormProfiles,
  saveScaleConsumptionFactors,
  saveSynthesisProgram,
  saveSynthesizerRuleOverrides,
} from "@/factory/oligo/batchQueries";

export const GET = factoryRoute((tx, { actor }) => getOligoNormProfiles(tx, actor));

export const POST = factoryRoute((tx, { actor, body }) => {
  const b = (body ?? {}) as { action?: string };
  if (b.action === "save_synth_overrides") {
    return saveSynthesizerRuleOverrides(tx, actor, body);
  }
  if (b.action === "save_scale_factors") {
    return saveScaleConsumptionFactors(tx, actor, body);
  }
  if (b.action === "save_program") {
    return saveSynthesisProgram(tx, actor, body);
  }
  if (b.action === "delete_program" && typeof (b as any).id === "string") {
    return deleteSynthesisProgram(tx, actor, (b as any).id);
  }
  return getOligoNormProfiles(tx, actor);
});
