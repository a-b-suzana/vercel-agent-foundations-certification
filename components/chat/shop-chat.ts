/** The shopping chat's owner: its own storage, its own route, and the return side-effect guard. */
import { createChatOwner } from "@/components/chat/chat-owner";
import { shopStorage } from "@/lib/chat-storage/shop";

export const shopChat = createChatOwner({
  storage: shopStorage,
  api: "/api/chat",
  // A retry must never file a second return.
  sideEffectTool: "returnOrder",
});
