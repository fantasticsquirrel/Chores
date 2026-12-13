import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, Card, FormField, InlineNotice, TextInput } from "../ui";
import { opsApi } from "./api/client";
import { useOpsRead } from "./useOpsRead";
import { OwnerPagination } from "./OwnerPagination";

export function OwnerDirectory() {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [params, setParams] = useSearchParams();
  const options = [
    "none",
    "active",
    "trialing",
    "billing_retry",
    "canceled_active",
    "grace_period",
    "revoked",
    "expired",
    "refunded",
    "complimentary",
  ];
  const status = options.find((key) => key === params.get("status"));
  const payments =
    params.get("payments") === "on"
      ? "on"
      : params.get("payments") === "off"
        ? "off"
        : undefined;
  const results = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  function filter(key: string, value: string) {
    setOffset(0);
    setParams(
      (prev) => {
        if (value) prev.set(key, value);
        else prev.delete(key);
        return prev;
      },
      { replace: true },
    );
  }
  useEffect(() => {
    if (query === draft.trim()) return;
    const timer = window.setTimeout(() => {
      setOffset(0);
      setQuery(draft.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, query]);
  const read = useOpsRead(
    useCallback(
      () =>
        opsApi.listOwnerHouseholds({
          query,
          offset,
          limit: 25,
          ...(payments && { payments }),
          ...(status && { status }),
        }),
      [query, offset, payments, status],
    ),
  );
  function search(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    if (query === draft.trim() && offset === 0) read.retry();
    setQuery(draft.trim());
  }
  function clear() {
    setParams({}, { replace: true });
    setDraft("");
    setQuery("");
    setOffset(0);
    if (!query && offset === 0) read.retry();
  }
  return (
    <Card as="section" className="ops-panel">
      <h2>Households</h2>
      <p>
        Browse all households or search any adult member’s email, household
        name, or ID. Owner email is redacted.
      </p>
      <form ref={form} className="ops-search" onSubmit={search}>
        <FormField label="Household name, ID, or member email">
          <TextInput
            type="search"
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && query === draft.trim()) {
                e.preventDefault();
                results.current?.querySelector("a")?.focus();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDraft("");
                setQuery("");
                setOffset(0);
              }
            }}
            maxLength={200}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </FormField>
        <Button type="submit">Search</Button>
        <Button onClick={clear}>Clear search</Button>
      </form>
      <div className="ops-actions">
        <FormField label="Payments">
          <select
            className="ui-control"
            value={payments ?? ""}
            onChange={(e) => filter("payments", e.target.value)}
          >
            <option value="">All households</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </FormField>
        <FormField label="Subscription">
          <select
            className="ui-control"
            value={status ?? ""}
            onChange={(e) => filter("status", e.target.value)}
          >
            <option value="">All statuses</option>
            {options.map((key) => (
              <option value={key} key={key}>
                {key === "none" ? "No subscription" : key.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      {read.pending || query !== draft.trim() ? (
        <p role="status">Loading households…</p>
      ) : read.error ? (
        <InlineNotice variant="error">
          {read.error}
          <Button onClick={read.retry}>Retry households</Button>
        </InlineNotice>
      ) : read.data ? (
        <>
          {read.data.items.length === 0 ? (
            <p>No households found.</p>
          ) : (
            <div
              ref={results}
              className="ops-result-list"
              onKeyDown={(e) => {
                if (!["ArrowDown", "ArrowUp", "Escape"].includes(e.key)) return;
                e.preventDefault();
                const links = Array.from(e.currentTarget.querySelectorAll("a"));
                const index = links.indexOf(e.target as HTMLAnchorElement);
                if (e.key === "Escape" || (e.key === "ArrowUp" && index === 0))
                  form.current?.querySelector("input")?.focus();
                else links[index + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
              }}
            >
              <small role="status">
                {read.data.total} matching{" "}
                {read.data.total === 1 ? "household" : "households"}
              </small>
              {read.data.items.map((item) => (
                <Link
                  className="ops-result"
                  key={item.id}
                  to={`/ops/households/${item.id}`}
                >
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      Household #{item.id} · {item.timezone}
                    </small>
                  </span>
                  <span>
                    {item.owner_email}
                    <small>
                      {item.active_account_count} active / {item.account_count}{" "}
                      accounts
                    </small>
                  </span>
                  <span>{item.billing_status.replace(/_/g, " ")}</span>
                </Link>
              ))}
            </div>
          )}
          <OwnerPagination
            {...read.data}
            count={read.data.items.length}
            label="households"
            onOffset={setOffset}
          />
        </>
      ) : null}
    </Card>
  );
}
