import Agenda from "agenda";
import addRefreshFactTableColumnsJob, {
  queueFactTableColumnsRefresh,
  queueFactTableColumnsRefreshAt,
} from "back-end/src/jobs/refreshFactTableColumns";
import { testMongoUri } from "../test-helpers";

let mockRefreshHours = 168;
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  get FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS() {
    return mockRefreshHours;
  },
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const factTable = { id: "ftb_1", organization: "org_1" };

let agenda: Agenda;

beforeEach(async () => {
  mockRefreshHours = 168;
  agenda = new Agenda({
    db: { address: testMongoUri(), collection: "agendaJobs" },
  });
  await agenda._ready;
});

afterEach(async () => {
  await agenda._collection.drop();
  await agenda.close();
});

describe("the weekly fact table refresh sweep", () => {
  const sweepJobs = () =>
    agenda._collection
      .find({ name: "queueScheduledFactTableColumnsRefreshes" })
      .toArray();

  it("keeps its next run when the server restarts", async () => {
    await addRefreshFactTableColumnsJob(agenda);
    const nextRunAt = new Date(Date.now() + 3 * DAY_MS);
    await agenda._collection.updateMany(
      { name: "queueScheduledFactTableColumnsRefreshes" },
      { $set: { nextRunAt } },
    );

    await addRefreshFactTableColumnsJob(agenda);

    const jobs = await sweepJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].nextRunAt).toEqual(nextRunAt);
  });

  it("uses a changed refresh interval", async () => {
    await addRefreshFactTableColumnsJob(agenda);
    mockRefreshHours = 24;
    await addRefreshFactTableColumnsJob(agenda);

    const jobs = await sweepJobs();
    expect(jobs.map((j) => j.repeatInterval)).toEqual(["24 hours"]);
  });
});

describe("queueFactTableColumnsRefreshAt", () => {
  const refreshJobs = () =>
    agenda._collection.find({ name: "refreshFactTableColumns" }).toArray();

  beforeEach(async () => {
    await addRefreshFactTableColumnsJob(agenda);
  });

  it("doesn't delay a refresh that is already due sooner", async () => {
    await queueFactTableColumnsRefresh(factTable);
    const [due] = await refreshJobs();

    await queueFactTableColumnsRefreshAt(
      factTable,
      new Date(Date.now() + 3 * DAY_MS),
    );

    const jobs = await refreshJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].nextRunAt).toEqual(due.nextRunAt);
  });

  it("schedules a refresh that already ran or is due later", async () => {
    await queueFactTableColumnsRefresh(factTable);
    await agenda._collection.updateMany(
      { name: "refreshFactTableColumns" },
      { $set: { nextRunAt: null } },
    );
    const runAt = new Date(Date.now() + 3 * DAY_MS);
    await queueFactTableColumnsRefreshAt(factTable, runAt);
    expect((await refreshJobs()).map((j) => j.nextRunAt)).toEqual([runAt]);

    const sooner = new Date(Date.now() + DAY_MS);
    await queueFactTableColumnsRefreshAt(factTable, sooner);
    expect((await refreshJobs()).map((j) => j.nextRunAt)).toEqual([sooner]);
  });
});
