/** The admin chat's owner: its own storage and route. Admin tools are read-only, so a retry is safe. */
import { createChatOwner } from "@/components/chat/chat-owner";
import { adminStorage } from "@/lib/chat-storage/admin";

export const adminChat = createChatOwner({
  storage: adminStorage,
  api: "/api/admin/chat",
});
