export interface BigQueryConnectionParams {
  authType?: "auto" | "json";
  apiEndpoint?: string;
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
  /** Full raw JSON from the uploaded GCP key file; used as the event forwarder's service account key when the draft has no embedded copy. */
  serviceAccountJson?: string;
  reservation?: string;
  defaultProject: string;
  defaultDataset: string;
}
