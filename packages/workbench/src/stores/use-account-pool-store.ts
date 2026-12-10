import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

/** 账号池只做备用 Muse 账号的登记与手动切换记录，不保存密码与任何登录凭证。 */
export const MAX_POOL_ACCOUNTS = 5;

export type MuseAccountEntry = {
    id: string;
    remark: string;
    emailHint: string;
    quotaNotes: string;
    enabled: boolean;
    createdAt: string;
};

export type MuseAccountInput = { remark: string; emailHint: string; quotaNotes: string };

type AccountPoolStore = {
    accounts: MuseAccountEntry[];
    activeId: string | null;
    addAccount: (input: MuseAccountInput) => boolean;
    updateAccount: (id: string, patch: Partial<MuseAccountInput>) => void;
    removeAccount: (id: string) => void;
    setEnabled: (id: string, enabled: boolean) => void;
    setActive: (id: string | null) => void;
};

export const useAccountPoolStore = create<AccountPoolStore>()(persist((set, get) => ({
    accounts: [],
    activeId: null,
    addAccount: (input) => {
        if (get().accounts.length >= MAX_POOL_ACCOUNTS || !input.remark.trim()) return false;
        set((state) => ({
            accounts: [...state.accounts, {
                id: nanoid(),
                remark: input.remark.trim(),
                emailHint: input.emailHint.trim(),
                quotaNotes: input.quotaNotes.trim(),
                enabled: true,
                createdAt: new Date().toISOString(),
            }],
        }));
        return true;
    },
    updateAccount: (id, patch) => set((state) => ({
        accounts: state.accounts.map((item) => item.id !== id ? item : {
            ...item,
            remark: patch.remark === undefined ? item.remark : patch.remark.trim(),
            emailHint: patch.emailHint === undefined ? item.emailHint : patch.emailHint.trim(),
            quotaNotes: patch.quotaNotes === undefined ? item.quotaNotes : patch.quotaNotes.trim(),
        }),
    })),
    removeAccount: (id) => set((state) => ({
        accounts: state.accounts.filter((item) => item.id !== id),
        activeId: state.activeId === id ? null : state.activeId,
    })),
    setEnabled: (id, enabled) => set((state) => ({
        accounts: state.accounts.map((item) => item.id === id ? { ...item, enabled } : item),
        // 停用当前账号时不自动切到别的账号，等用户手动选。
        activeId: !enabled && state.activeId === id ? null : state.activeId,
    })),
    setActive: (id) => {
        if (id === null) { set({ activeId: null }); return; }
        if (get().accounts.some((item) => item.id === id && item.enabled)) set({ activeId: id });
    },
}), { name: "infinite-canvas:account_pool", partialize: (state) => ({ accounts: state.accounts, activeId: state.activeId }) }));

/** 当前启用的备用账号（未选或已被停用/删除时返回 null）。 */
export function activePoolAccount(): MuseAccountEntry | null {
    const { accounts, activeId } = useAccountPoolStore.getState();
    return accounts.find((item) => item.id === activeId && item.enabled) ?? null;
}
