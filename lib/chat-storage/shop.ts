/**
 * Browser storage for the SHOPPING chat. Own keys, own id prefix and own limits,
 * so it can never mix with the admin chat.
 *
 * The current chat is kept in sessionStorage (this tab). Previous chats are kept
 * in localStorage so a shopper can come back to them later. Nothing here is
 * secret: it is only messages the shopper already saw.
 */
import { createChatStorage } from "@/lib/chat-storage/core";

export const SHOP_MAX_MESSAGES = 40; // must not exceed MAX_MESSAGES in app/api/chat/route.ts

export const shopStorage = createChatStorage({
  storageKey: "ship-it-shop:shop-chat:v1",
  archiveKey: "ship-it-shop:shop-chat-archive:v1",
  idPrefix: "shop_",
  maxMessages: SHOP_MAX_MESSAGES,
  area: "session",
  compact: null,
  archiveArea: "local",
});
