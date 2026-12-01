import { supabase } from './supabase';
import { createWebLogoutFlow } from './web-logout-flow';

export const logoutFlow = createWebLogoutFlow({
    async session() {
        if (!supabase) throw new Error('Supabase is not configured');
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        return data.session;
    },
    async signOut() {
        if (!supabase) throw new Error('Supabase is not configured');
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        if (error) throw error;
    },
    onSessionChange(listener) {
        if (!supabase || typeof window === 'undefined') return () => {};
        const { data } = supabase.auth.onAuthStateChange((_event, session) => { listener(session); });
        return () => data.subscription.unsubscribe();
    },
});
