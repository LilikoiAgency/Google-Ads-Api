/** An error whose message is safe to show to the AI client. */
export class ReadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadError';
  }
}
