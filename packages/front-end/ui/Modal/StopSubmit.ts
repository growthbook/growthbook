// Thrown from a modal's submit to keep it open without an error, scroll, or
// error tracking, e.g. to reveal a warning the user must acknowledge first.
export class StopSubmit extends Error {
  // Set when the submit worked and the modal stays open only to show what's
  // next, so it still counts as a successful submit.
  constructor(readonly succeeded = false) {
    super();
  }
}
