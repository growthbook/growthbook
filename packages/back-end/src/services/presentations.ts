import uniqid from "uniqid";
import {
  PresentationInterface,
  PresentationSlide,
} from "shared/types/presentation";
import { ExperimentInterface } from "shared/types/experiment";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { PresentationModel } from "back-end/src/models/PresentationModel";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import { getLatestSuccessfulSnapshot } from "back-end/src/models/ExperimentSnapshotModel";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

//import {query} from "back-end/src/config/postgres";

export function getPresentationsByOrganization(organization: string) {
  return PresentationModel.find({
    organization,
  });
}

export async function getPresentationById(id: string) {
  if (id && typeof id !== "string") return null;
  return PresentationModel.findOne({
    id,
  });
}

export async function getPresentationSnapshots(
  context: ReqContext | ApiReqContext,
  expIds: string[],
) {
  const experiments = await getExperimentsByIds(context, expIds);

  const withSnapshots: {
    experiment: ExperimentInterface;
    snapshot: ExperimentSnapshotInterface | null;
  }[] = [];
  const promises = experiments.map(async (experiment) => {
    // get best phase to show:
    const phase = experiment.phases.length - 1;
    const snapshot = await getLatestSuccessfulSnapshot({
      context,
      experiment: experiment.id,
      phase,
    });
    withSnapshots.push({
      experiment,
      snapshot: snapshot ? snapshot : null,
    });
  });
  await Promise.all(promises);
  // getExperimentsByIds returns experiments in any order, we want to put it
  // back into the order that was requested in the original call.
  return withSnapshots.sort((a, b) => {
    return expIds.indexOf(a.experiment.id) - expIds.indexOf(b.experiment.id);
  });
}

export async function removeExperimentFromPresentations(
  organization: string,
  experiment: string,
) {
  const presentations = await PresentationModel.find({
    organization,
    "slides.id": experiment,
  });

  await Promise.all(
    presentations.map(async (presentation) => {
      presentation.slides = presentation.slides.filter(
        (obj) => obj.id !== experiment || obj.type !== "experiment",
      );
      presentation.markModified("slides");
      await presentation.save();
    }),
  );
}

export async function createPresentation(data: Partial<PresentationInterface>) {
  if (!data.slides || !data.userId || !data.organization) {
    throw new Error("Missing required presentation data");
  }

  const exps: PresentationSlide[] = [...data.slides];
  const pres: PresentationInterface = {
    slides: exps,
    title: data?.title || "",
    description: data?.description || "",
    userId: data.userId,
    organization: data.organization,
    voting: data?.voting || true,
    theme: data?.theme || "",
    id: uniqid("pres_"),
    dateCreated: new Date(),
    dateUpdated: new Date(),
  };
  if (data?.options) {
    pres.options = data.options;
  }
  if (data?.customTheme) {
    pres.customTheme = data.customTheme;
  }

  return PresentationModel.create(pres);
}

export function deletePresentationById(id: string) {
  return PresentationModel.deleteOne({
    id,
  });
}
