const key = 'mh-studio-tutorial-handoff';
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function rememberTutorialHandoff(id?: string | null): void {
  try {
    if (id && validId.test(id)) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch { }
}

export function restoreTutorialHandoff(destination: URL): void {
  try {
    const id = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (id && validId.test(id)) destination.searchParams.set('handoff', id);
  } catch { }
}
