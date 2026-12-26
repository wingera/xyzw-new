import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  AdminUserPageSchema,
  AdminUserSearchSchema,
  type AdminUserPage,
  type AdminUserSearch,
} from "@xyzw/contracts";
import { apiFetch } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";

export function nextUserCursor(page: AdminUserPage) {
  const last = page.items.at(-1);
  if (!page.hasMore || !last) return undefined;
  return { id: last.id, createdAt: last.createdAt };
}

export async function fetchAdminUserPage(
  input: AdminUserSearch,
  signal?: AbortSignal
) {
  const body = AdminUserSearchSchema.parse(input);
  return AdminUserPageSchema.parse(
    await apiFetch<unknown>("/api/v1/admin/users/search", {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    })
  );
}

export function useAdminUsersQuery(adminId: string | undefined, search: string) {
  const [q, setQuery] = useState("");
  const [lastRow, setLastRow] = useState<HTMLTableRowElement | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const query = useInfiniteQuery({
    queryKey: [...queryKeys.adminUsers, adminId, q],
    initialPageParam: undefined as AdminUserSearch["before"],
    queryFn: ({ pageParam, signal }) =>
      fetchAdminUserPage({ q, before: pageParam }, signal),
    getNextPageParam: nextUserCursor,
    enabled: !!adminId,
    retry: false,
  });
  const { hasNextPage, fetchNextPage, isFetching, isError } = query;
  useEffect(() => {
    if (!lastRow || !hasNextPage || isFetching || isError || q !== search.trim()) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: "400px" }
    );
    observer.observe(lastRow);
    return () => observer.disconnect();
  }, [lastRow, hasNextPage, fetchNextPage, isFetching, isError, q, search]);
  return {
    ...query,
    setLastRow,
    totalUsers: query.data?.pages[0]?.totalUsers ?? 0,
    items: query.data?.pages.flatMap((page) => page.items) ?? [],
    isPending: query.isPending || q !== search.trim(),
  };
}
