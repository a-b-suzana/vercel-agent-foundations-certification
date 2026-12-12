"use client";

/**
 * Sign-out button for the admin page. Forgets the saved admin conversations in
 * this tab first (they can hold back-office data), then runs the server action
 * that ends the session.
 */
import { logoutAction } from "@/lib/admin-actions";
import { clearAdminChatStorage } from "@/lib/chat-storage/admin";
import { Button } from "@/components/ui/button";

export function AdminSignOut() {
  return (
    <form action={logoutAction} onSubmit={() => clearAdminChatStorage()}>
      <Button type="submit" variant="ghost" size="sm">
        Sign out
      </Button>
    </form>
  );
}
