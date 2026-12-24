// Requests to an account's server (`apps/server/src/accounts.rs`).

import type { NewKeys } from './crypto';

/** What went wrong, in words for the user. `status` 0: the server could not be reached. */
export class CloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The version a file is at, when it is another than expected. */
    readonly version?: number,
  ) {
    super(message);
  }
}

export const offline = (e: unknown): boolean => e instanceof CloudError && e.status === 0;

export interface FileInfo {
  id: string;
  version: number;
  size: number;
  /** Seconds since 1970. */
  changed: number;
}
export interface Listing {
  files: FileInfo[];
  used: number;
  limit: number;
  /** Whether this account may keep files. Servers from before invitations do not say: everyone could. */
  invited?: boolean;
  /** Whether it can invite others. */
  owner?: boolean;
}

export interface Invitation {
  id: number;
  code: string;
  note: string;
  /** Seconds since 1970. */
  made: number;
  used_by: string | null;
  /** Bytes that account keeps. */
  stored: number;
}

/** Where the account service of a play server (`wss://…/ws`) is. */
export function serviceOf(server: string): string {
  const u = new URL(server);
  return `${u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:'}//${u.host}`;
}

const TIME_LIMIT = 30_000;
/** Files can be large and connections slow. */
const FILE_LIMIT = 10 * 60_000;

export class CloudServer {
  constructor(
    readonly base: string,
    private readonly token: string | null = null,
    private readonly send: typeof fetch = (...a) => fetch(...a),
  ) {}

  as(token: string): CloudServer {
    return new CloudServer(this.base, token, this.send);
  }

  async request(method: string, path: string, body?: BodyInit, limit = TIME_LIMIT): Promise<Response> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), limit);
    let r: Response;
    try {
      r = await this.send(`${this.base}${path}`, {
        method,
        body,
        signal: stop.signal,
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        },
      });
      // The time limit is for the whole answer, not only its beginning.
      const whole = await r.arrayBuffer();
      r = new Response(whole.byteLength ? whole : null, { status: r.status, headers: r.headers });
    } catch {
      throw new CloudError('Could not reach the 4Knights server. Check the internet connection.', 0);
    } finally {
      clearTimeout(timer);
    }
    if (r.ok) return r;
    const told = (await r.json().catch(() => null)) as { error?: unknown; version?: unknown } | null;
    const message = typeof told?.error === 'string' ? told.error : `The 4Knights server answered ${r.status}.`;
    throw new CloudError(message, r.status, typeof told?.version === 'number' ? told.version : undefined);
  }

  private async post<T>(path: string, body: object): Promise<T> {
    const r = await this.request('POST', path, JSON.stringify(body));
    return (r.status === 204 ? null : await r.json()) as T;
  }

  about = async (): Promise<{ accounts?: boolean; cloud: { limit: number } | null }> => (await this.request('GET', '/api/server')).json();
  salt = (name: string) => this.post<{ salt: string | null }>('/api/account/salt', { name });
  register = (name: string, keys: NewKeys) => this.post<{ name: string; token: string }>('/api/account/register', { name, ...keys });
  login = (name: string, auth: string) => this.post<{ name: string; token: string; wrapped: string | null }>('/api/account/login', { name, auth });
  logout = () => this.post<null>('/api/account/logout', {});
  recover = (name: string, auth: string) => this.post<{ name: string; recovery_wrapped: string | null }>('/api/account/recover', { name, recovery_auth: auth });
  reset = (name: string, code: string, keys: NewKeys) => this.post<{ name: string; token: string }>('/api/account/reset', { name, code, keys });
  changePassword = (auth: string, keys: NewKeys) => this.post<null>('/api/account/password', { auth, keys });
  deleteAccount = (auth: string) => this.post<null>('/api/account/delete', { auth });
  account = async (): Promise<{ name: string; used: number; limit: number | null; salt: string | null; wrapped: string | null }> => (await this.request('GET', '/api/account')).json();

  useInvitation = (code: string) => this.post<{ limit: number }>('/api/invitation', { code });
  invitations = async (): Promise<Invitation[]> => ((await (await this.request('GET', '/api/invitations')).json()) as { invitations: Invitation[] }).invitations;
  invite = async (note: string): Promise<string> => (await this.post<{ code: string }>('/api/invitations', { note })).code;
  uninvite = async (id: number): Promise<void> => void (await this.request('DELETE', `/api/invitations/${id}`));

  list = async (): Promise<Listing> => (await this.request('GET', '/api/cloud')).json();
  async get(id: string): Promise<{ version: number; bytes: Uint8Array }> {
    const r = await this.request('GET', `/api/cloud/${id}`, undefined, FILE_LIMIT);
    return { version: Number(r.headers.get('x-version')), bytes: new Uint8Array(await r.arrayBuffer()) };
  }
  /** Stores a file as version `was + 1`. */
  async put(id: string, was: number, bytes: Uint8Array): Promise<{ version: number; used: number }> {
    return (await this.request('PUT', `/api/cloud/${id}?was=${was}`, bytes, FILE_LIMIT)).json();
  }
  /** Lets whoever knows the answer read a file. */
  share = async (file: string): Promise<string> => (await this.post<{ id: string }>('/api/share', { file })).id;
  shares = async (): Promise<{ id: string; file: FileInfo }[]> => ((await (await this.request('GET', '/api/share')).json()) as { shares: { id: string; file: FileInfo }[] }).shares;
  /** A shared file; no account is needed. */
  shared = async (id: string): Promise<Uint8Array> => new Uint8Array(await (await this.request('GET', `/api/share/${id}`, undefined, FILE_LIMIT)).arrayBuffer());
  async remove(id: string, was: number): Promise<{ used: number }> {
    return (await this.request('DELETE', `/api/cloud/${id}?was=${was}`)).json();
  }
}
