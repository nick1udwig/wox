import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCheck, History, Inbox, RefreshCw } from "lucide-react";
import type { InteractionFilter, InteractionsPage } from "@wox/contracts";
import { Button } from "@wox/ui";
import { InteractionCard } from "../components/InteractionCard";
import { api } from "../lib/api";
import { useToast } from "../components/Toast";

const filters: Array<{ value: InteractionFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "replies", label: "Replies" },
  { value: "mentions", label: "Mentions" },
  { value: "quotes", label: "Quotes" },
  { value: "unread", label: "Unread" },
];

export function InboxPage() {
  const [filter, setFilter] = useState<InteractionFilter>("all");
  const [olderAvailable, setOlderAvailable] = useState(true);
  const queryClient = useQueryClient();
  const toast = useToast();
  const interactions = useInfiniteQuery({
    queryKey: ["interactions", filter],
    queryFn: ({ pageParam }) =>
      api<InteractionsPage>(
        `/api/interactions?filter=${filter}&limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const sync = useMutation({
    mutationFn: () => api<{ imported: number }>("/api/sync", { method: "POST" }),
    onSuccess: (result) => {
      toast.show(result.imported ? `${result.imported} new interaction${result.imported === 1 ? "" : "s"}.` : "Inbox is up to date.");
      void queryClient.invalidateQueries({ queryKey: ["interactions"] });
      void queryClient.invalidateQueries({ queryKey: ["sync-status"] });
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const pullOlder = useMutation({
    mutationFn: () => api<{ imported: number; hasMore: boolean; historyLimitReached: boolean }>("/api/sync/older", { method: "POST" }),
    onSuccess: (result) => {
      setOlderAvailable(result.hasMore);
      toast.show(
        result.imported
          ? `Pulled ${result.imported} older interaction${result.imported === 1 ? "" : "s"}.`
          : result.historyLimitReached
            ? "No more @s within the one-month history limit."
            : "No older @s found.",
      );
      void queryClient.invalidateQueries({ queryKey: ["interactions"] });
      void queryClient.invalidateQueries({ queryKey: ["sync-status"] });
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const readAll = useMutation({
    mutationFn: () => api<{ updated: number }>("/api/interactions/read-all", { method: "POST" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["interactions"] }),
  });

  return (
    <div className="page inbox-page">
      <div className="inbox-toolbar" aria-label="Inbox actions">
        <Button variant="secondary" onClick={() => readAll.mutate()} disabled={!interactions.data?.pages[0]?.unreadCount || readAll.isPending}>
          <CheckCheck size={16} /> Mark all read
        </Button>
        <Button variant="secondary" onClick={() => pullOlder.mutate()} disabled={!olderAvailable || pullOlder.isPending || sync.isPending}>
          <History size={16} /> {pullOlder.isPending ? "Pulling" : olderAvailable ? "Pull older @s" : "No older @s"}
        </Button>
        <Button onClick={() => sync.mutate()} disabled={sync.isPending || pullOlder.isPending}>
          <RefreshCw className={sync.isPending ? "spin" : ""} size={16} /> {sync.isPending ? "Syncing" : "Sync"}
        </Button>
      </div>
      <div className="filter-tabs" role="tablist" aria-label="Inbox filter">
        {filters.map((item) => (
          <button key={item.value} role="tab" aria-selected={filter === item.value} className={filter === item.value ? "is-active" : ""} onClick={() => setFilter(item.value)}>
            {item.label}{item.value === "unread" && interactions.data?.pages[0]?.unreadCount ? <span>{interactions.data.pages[0].unreadCount}</span> : null}
          </button>
        ))}
      </div>
      {interactions.isPending ? <InboxSkeleton /> : null}
      {interactions.isError ? <div className="error-state"><h2>Inbox could not load</h2><p>{interactions.error.message}</p><Button onClick={() => interactions.refetch()}>Try again</Button></div> : null}
      {interactions.data?.pages[0]?.items.length === 0 ? (
        <div className="empty-state"><span className="empty-orbit"><Inbox /></span><h2>{filter === "unread" ? "You’re all caught up." : "It’s quiet here."}</h2><p>New replies, mentions, and quotes will appear after the next sync.</p></div>
      ) : null}
      <div className="interaction-list">
        {interactions.data?.pages.flatMap((page) => page.items).map((interaction) => <InteractionCard key={interaction.post.id} interaction={interaction} />)}
      </div>
      {interactions.hasNextPage ? (
        <div className="load-more-row">
          <Button variant="secondary" onClick={() => interactions.fetchNextPage()} disabled={interactions.isFetchingNextPage}>
            {interactions.isFetchingNextPage ? "Loading…" : "Load older interactions"}
          </Button>
          <span>Only this bounded Inbox is paginated.</span>
        </div>
      ) : null}
    </div>
  );
}

function InboxSkeleton() {
  return <div className="skeleton-list" aria-label="Loading inbox"><div /><div /><div /></div>;
}
