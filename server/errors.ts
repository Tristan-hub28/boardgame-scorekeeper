export class ApiError extends Error {
  constructor(public status: number, message: string, public code = "BAD_REQUEST") { super(message); }
}
