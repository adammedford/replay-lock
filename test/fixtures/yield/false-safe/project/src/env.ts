const API = process.env.STILLHOLDS_API_URL;
const { STILLHOLDS_TOKEN } = process.env;

export function apiUrl(path: string): string {
  return `${API}${path}`;
}

export function token(): string {
  return `${STILLHOLDS_TOKEN}`;
}
