"use client";

/**
 * "Previous chats" menu, shared by both chats. The list comes from the owner's
 * storage (browser only). It is read again every time the menu opens, and the
 * button is hidden when there is nothing to show.
 */
import { useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ArchivedChat } from "@/lib/chat-storage/core";

type Props = {
  /** Reads the saved chats (newest first). */
  list: () => ArchivedChat[];
  /** Called with the chat id the user picked. */
  onOpen: (chatId: string) => void;
  /** One line shown above the list, about how fresh the old content is. */
  note: string;
  disabled?: boolean;
};

function shortDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

export function PreviousChats({ list, onOpen, note, disabled }: Props) {
  const [chats, setChats] = useState<ArchivedChat[]>(() => list());

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) setChats(list()); // read again every time the menu opens
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label="Open a previous chat">
          <History aria-hidden="true" />
          Previous chats
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{note}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {chats.length === 0 ? (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">No previous chats yet.</div>
        ) : (
          chats.map((chat) => (
            <DropdownMenuItem key={chat.chatId} onSelect={() => onOpen(chat.chatId)}>
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{shortDate(chat.updatedAt)}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
