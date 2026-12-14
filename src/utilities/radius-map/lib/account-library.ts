import {
  createAccountLibrary,
  type ConflictReview as Review,
  type LibraryView,
} from "../../../../packages/accounts/library";
export { SETTLED_STATUSES } from "../../../../packages/accounts/library";
import {
  mergeLibraries,
  readMeasurementsDocument,
  requireDocumentFits,
  sameLibrary,
  sameMeasurement,
  toMeasurementsDocument,
  toSavedMeasurements,
  RADIUS_ACCOUNT_APP as app,
  RADIUS_ACCOUNT_DOCUMENT as documentName,
  type MeasurementsDocument,
} from "./account-measurements";
import { saveMeasurement, type SavedMeasurement, type SavedMeasurementInput } from "./measurements";

export type ConflictReview = Review<MeasurementsDocument>;
export type RadiusAccountView = LibraryView<MeasurementsDocument>;
const database = "austingarrod.radius-map.accounts.v1";
const empty: MeasurementsDocument = { version: 1, measurements: [] };
const signedOutStatus = "Sign in to save and sync measurements.";

export function createRadiusAccountLibrary(render: (view: RadiusAccountView) => void) {
  const account = createAccountLibrary(
    {
      app,
      documentName,
      database,
      empty,
      signedOutStatus,
      readDocument: readMeasurementsDocument,
      requireDocumentFits,
      sameLibrary,
      mergeLibraries,
    },
    render,
  );

  /**
   * Create, update or delete one measurement. `restore` brings a deleted
   * measurement back under its original id and creation time (undo).
   */
  async function change(
    input: SavedMeasurementInput | null,
    original?: SavedMeasurement,
    restore?: { id: string; createdAt: string },
  ): Promise<void> {
    await account.change((current) => {
      const measurements = toSavedMeasurements(current);
      const existing = original && measurements.find((item) => item.id === original.id);
      if (
        original &&
        (!existing || !sameMeasurement(original, existing) || original.updatedAt !== existing.updatedAt)
      ) {
        throw new Error("This measurement changed. Open it again to edit the latest version.");
      }
      if (!original && restore && measurements.some((item) => item.id === restore.id)) {
        throw new Error("That measurement is already in your library.");
      }
      const remaining = measurements.filter((item) => item.id !== original?.id);
      const measurementId = original?.id ?? restore?.id ?? crypto.randomUUID();
      if (input)
        remaining.push(
          saveMeasurement(
            input,
            measurementId,
            new Date().toISOString(),
            original?.createdAt ?? restore?.createdAt,
          ),
        );
      const next = toMeasurementsDocument(remaining);
      // Deletions must remain available if a merge combined two libraries over the limit.
      if (input) requireDocumentFits(next);
      return next;
    });
  }
  return { ...account, change };
}
