/** An error whose message is safe to show to the person using the app. */
export class UserError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
