/**
 * Browser storage for the ADMIN chat. Own keys, own id prefix and own limits.
 *
 * The admin transcript can contain back-office data (ticket subjects, returns,
 * order ids), so BOTH the current chat and the previous chats are kept in
 * sessionStorage: they disappear when the tab closes and are never left behind
 * on the machine after the employee signs out. The sign-out action also clears
 * them (see clearAdminChatStorage).
 */
import { createChatStorage } from "@/lib/chat-storage/core";

export const ADMIN_MAX_MESSAGES = 40; // must not exceed MAX_MESSAGES in app/api/admin/chat/route.ts

export const ADMIN_STORAGE_KEY = "ship-it-shop:admin-chat:v1";
export const ADMIN_ARCHIVE_KEY = "ship-it-shop:admin-chat-archive:v1";

export const adminStorage = createChatStorage({
  storageKey: ADMIN_STORAGE_KEY,
  archiveKey: ADMIN_ARCHIVE_KEY,
  idPrefix: "admin_",
  maxMessages: ADMIN_MAX_MESSAGES,
  area: "session",
  compact: { maxTotal: 8000, maxField: 4500 },
  archiveArea: "session",
});

/** Forget every saved admin conversation in this browser tab. Called on sign-out. */
export function clearAdminChatStorage() {
  try {
    window.sessionStorage.removeItem(ADMIN_STORAGE_KEY);
    window.sessionStorage.removeItem(ADMIN_ARCHIVE_KEY);
  } catch {
    // storage unavailable: nothing to clear
  }
}
