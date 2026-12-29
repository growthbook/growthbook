import { Job, JobParameters } from "agenda";
import { Document, Filter } from "mongodb";
import {
  AGENDA_COLLECTION,
  getAgendaInstance,
} from "back-end/src/services/queueing";
import { getCollection } from "back-end/src/util/mongo.util";

// agenda.queryJobs() can't filter on nextRunAt and returns plain objects
export async function findAgendaJobs(filter: Filter<Document>): Promise<Job[]> {
  const docs = await getCollection(AGENDA_COLLECTION).find(filter).toArray();
  return docs.map(
    ({ _id, ...attrs }) =>
      new Job(getAgendaInstance(), {
        ...attrs,
        _id: _id.toHexString(),
      } as JobParameters),
  );
}
