import { confirmationError } from './auth-urls';
import { api } from './api';
export const authLinkIssue = typeof window === 'undefined' ? '' : confirmationError(window.location.href);
export const authConfigured = true;
export const authMessage = error => error?.message || 'Permintaan autentikasi gagal.';
export const supabase = {
  auth: {
    getSession: async () => { try { const user = await api.me(); return { data: { session: { user } }, error: null }; } catch { return { data: { session: null }, error: null }; } },
    signInWithPassword: async ({ email, password }) => { try { return { data: { session: { user: await api.login(email, password) } }, error: null }; } catch (error) { return { data: {}, error }; } },
    signUp: async ({ email, password, options }) => { try { return { data: { user: await api.register(email, password, options?.data?.display_name) }, error: null }; } catch (error) { return { data: {}, error }; } },
    signOut: async () => { try { await api.logout(); return { error: null }; } catch (error) { return { error }; } },
  },
  rpc: async (name, args) => { try { if (name === 'admin_members') return { data: await api.adminMembers(), error: null }; if (name === 'app_runtime_status') return { data: await api.runtimeStatus(), error: null }; return { data: null, error: new Error('Endpoint tidak tersedia.') }; } catch (error) { return { data: null, error }; } },
};
