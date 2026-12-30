import { PresentationModel } from "back-end/src/models/PresentationModel";
import { removeExperimentFromPresentations } from "back-end/src/services/presentations";
import { setupApp } from "../api/api.setup";

describe("removeExperimentFromPresentations", () => {
  const { isReady } = setupApp();

  it("leaves other organizations' presentations alone", async () => {
    await isReady;
    const slides = [
      { id: "exp_shared", type: "experiment" },
      { id: "exp_other", type: "experiment" },
    ];
    for (const organization of ["org_a", "org_b"]) {
      await PresentationModel.create({
        id: `pres_${organization}`,
        organization,
        userId: "u_1",
        title: "Deck",
        slides,
      });
    }

    await removeExperimentFromPresentations("org_a", "exp_shared");

    const slideIds = async (id: string) =>
      (await PresentationModel.findOne({ id }))?.slides.map((s) => s.id);
    expect(await slideIds("pres_org_a")).toEqual(["exp_other"]);
    expect(await slideIds("pres_org_b")).toEqual(["exp_shared", "exp_other"]);
  });
});
