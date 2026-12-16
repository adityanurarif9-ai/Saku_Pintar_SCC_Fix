export class AppError extends Error {
  constructor(message, status = 400, errors = []) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.errors = errors;
  }
}
export const badRequest = (message, errors = []) => new AppError(message, 400, errors);
export const unauthorized = (message = 'Login diperlukan.') => new AppError(message, 401);
export const forbidden = (message = 'Akses ditolak.') => new AppError(message, 403);
export const notFound = (message = 'Data tidak ditemukan.') => new AppError(message, 404);
export const conflict = (message, errors = []) => new AppError(message, 409, errors);
