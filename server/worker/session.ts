/** Who a request's cookie signs in, as the sign-in routes themselves say. */
export async function sessionUser(request: Request, auth: (request: Request) => Response | Promise<Response>) {
  const headers = new Headers();
  for (const name of ['cookie', 'cf-connecting-ip', 'user-agent']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const response = await auth(new Request(new URL('/api/auth/get-session', request.url), { headers }));
  if (!response.ok) throw new Error('No session answer');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}
