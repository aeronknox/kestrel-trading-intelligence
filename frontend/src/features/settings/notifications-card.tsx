"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label, Switch } from "@/components/ui/primitives";
import { ME_KEY } from "@/hooks/use-auth";
import { api } from "@/services/api";
import type { MutableNotification } from "@/types/api";

const KINDS: [MutableNotification, string, string][] = [
  ["order_filled", "Orders filled", "A resting order, stop, recurring buy or forward-test order filled in the background."],
  ["order_rejected", "Orders rejected", "An order couldn't fill when its price came, e.g. a risk limit or not enough cash."],
  ["order_expired", "Orders expired", "A resting order reached its time limit unfilled."],
  ["order_triggered", "Stop-limits not filled", "A stop-limit reached its stop but the price was already past its limit."],
  ["price_alert", "Price alerts", "An alert you set reached its level or % move (it still shows as fired in the list)."],
  ["drawdown", "Drawdown alert", "The portfolio fell your set % below its high."],
];

/** Which notifications reach the bell (and the webhook). Margin calls always do. */
export function NotificationsCard({ muted }: { muted: string[] }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (next: MutableNotification[]) => api.users.updateSettings({ muted_notifications: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
    onError: (e: Error) => toast.error(e.message),
  });
  const off = new Set(muted);

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Notifications</CardTitle>
          <CardDescription>
            What shows in the bell and goes to your webhook. Turning one off stops new ones; it doesn&apos;t change what happens to your orders.
            Margin calls are always shown, because they close positions.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="divide-y divide-border">
        {KINDS.map(([kind, label, hint]) => (
          <div key={kind} className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
            <div>
              <Label htmlFor={`notify-${kind}`}>{label}</Label>
              <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>
            </div>
            <Switch
              id={`notify-${kind}`}
              checked={!off.has(kind)}
              disabled={save.isPending}
              onCheckedChange={(on) => {
                const next = new Set(off);
                if (on) next.delete(kind);
                else next.add(kind);
                save.mutate([...next] as MutableNotification[]);
              }}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
