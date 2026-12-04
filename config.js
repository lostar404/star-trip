// App 和塗色頁共用的 Supabase 連線設定
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export const SUPABASE_URL = 'https://muxqzevxisuzwabfrfge.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_OlVvVwa6hNR1-w64a8okmA_IkdgBaZ2'; // 公開金鑰，本來就會放在網頁裡
export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
