// Stand-ins for the Next request scope: a cookie jar, a redirect that throws, a no-op revalidatePath, and after() callbacks the test runs by hand.
export const jar = new Map<string, string>();

export const afterState = { callbacks: [] as Array<() => unknown>, throws: false };

export const nextServer = <T extends object>(actual: T) => ({
  ...actual,
  after: (fn: () => unknown) => {
    if (afterState.throws) throw new Error("after() was called outside a request scope");
    afterState.callbacks.push(fn);
  },
});

export const nextHeaders = () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers(),
});

export const nextNavigation = () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
});

export const nextCache = () => ({ revalidatePath: () => undefined });
