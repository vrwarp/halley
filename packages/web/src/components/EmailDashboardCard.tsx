import type { UserDto } from "@halley/shared";
import { ChevronDown, Mail, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { HeldMailList } from "../email/HeldMail.js";
import { errorMessage } from "../lib/retry.js";

type Alias = {
  id: string;
  address: string;
  status: "pending" | "confirmed";
  proposedByAdmin: boolean;
};

type Waiting = { sessionId: string; title: string; status: string; count: number; outsiders: number; latestAt: string };

/**
 * Dashboard card for email requests: the address to write to, emails waiting for review in the
 * sessions you can review (published ones too, which the draft lists don't show), your other
 * addresses (with the confirmation an admin-added address needs), and for staff editors the held mail.
 */
export function EmailDashboardCard({
  user,
  onOpenSession,
}: {
  user: UserDto;
  onOpenSession: (id: string, opts?: { openEmailReview?: boolean }) => void;
}) {
  const [mailbox, setMailbox] = useState<string | null>(null);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [addr, setAddr] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<UserDto[]>([]);
  const [heldOpen, setHeldOpen] = useState(false);
  const [heldCount, setHeldCount] = useState(0);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [expanded, setExpanded] = useState(false);
  const staff = user.isAdmin || user.isStaffEditor;

  const load = useCallback(() => {
    api
      .myAliases()
      .then((r) => {
        setAliases(r.aliases);
        setMailbox(r.mailbox);
      })
      .catch((err) => console.warn("email aliases unavailable", err));
    api
      .waitingEmails()
      .then((r) => setWaiting(r.waiting))
      .catch((err) => console.warn("waiting emails unavailable", err));
    if (staff) {
      api
        .heldEmails()
        .then((r) => setHeldCount(r.held.length))
        .catch((err) => console.warn("held mail unavailable", err));
      api
        .emailPeople()
        .then((r) => setPeople(r.users))
        .catch((err) => console.warn("people unavailable", err));
    }
  }, [staff]);

  useEffect(() => {
    // Link from a confirmation email: /?confirmAlias=<id>&token=<t>
    const params = new URLSearchParams(window.location.search);
    const id = params.get("confirmAlias");
    const token = params.get("token");
    if (id) {
      params.delete("confirmAlias");
      params.delete("token");
      const qs = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${qs ? `?${qs}` : ""}`,
      );
      api
        .confirmMyAlias(id, token ?? undefined)
        .then(() => {
          setNotice("Address confirmed. Email from it now counts as you.");
          load();
        })
        .catch((err) => setError(errorMessage(err)));
    }
    load();
  }, [load]);

  const pendingFromAdmin = aliases.filter(
    (a) => a.status === "pending" && a.proposedByAdmin,
  );
  // Collapsed to one line unless something needs the person's attention
  const needsAttention =
    pendingFromAdmin.length > 0 ||
    heldCount > 0 ||
    waiting.length > 0 ||
    Boolean(notice) ||
    Boolean(error);
  useEffect(() => {
    if (needsAttention) setExpanded(true);
  }, [needsAttention]);

  // Hidden unless email requests are switched on (the server sends the mailbox only then)
  if (!mailbox) return null;

  return (
    <section className="rounded-2xl border border-[#E7E5E4] bg-white">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left sm:px-5"
      >
        <Mail className="h-4 w-4 shrink-0 text-stone-700" />
        <span className="min-w-0 flex-1 truncate text-sm text-stone-700">
          <span className="font-semibold text-stone-900">Email requests</span>
          <span className="text-stone-500"> · {mailbox}</span>
        </span>
        {waiting.length > 0 && (
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
            {waiting.reduce((n, w) => n + w.count, 0)} waiting
          </span>
        )}
        {staff && heldCount > 0 && (
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
            {heldCount} held
          </span>
        )}
        {pendingFromAdmin.length > 0 && (
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
            Confirm address
          </span>
        )}
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-stone-400 transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded && (
        <div className="border-t border-stone-100 px-4 pb-4 pt-3 sm:px-5">
          <p className="text-xs text-stone-600">
            Email <strong className="select-all">{mailbox}</strong> (in To,
            not Cc) to start a draft. Halley answers by email with a link to
            the draft; reply to keep going. Emails from other people in the
            thread wait here for you to add them. Nothing goes live until someone publishes it here.
          </p>
          {waiting.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-semibold text-stone-800">Emails waiting for review</p>
              <ul className="mt-1 divide-y divide-stone-100">
                {waiting.map((w) => (
                  <li key={w.sessionId} className="flex items-center gap-2 py-1.5 text-xs">
                    <span className="min-w-0 flex-1 truncate text-stone-700">
                      <span className="font-medium text-stone-900">{w.title}</span>
                      {(w.status === "published" || w.status === "merged") && <span className="text-stone-500"> · published</span>}
                      <span className="text-stone-500">
                        {" "}· {w.count} email{w.count === 1 ? "" : "s"}
                        {w.outsiders > 0 ? ` (${w.outsiders} from outside)` : ""}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenSession(w.sessionId, { openEmailReview: true })}
                      className="shrink-0 rounded-md border border-stone-200 px-2 py-0.5 font-medium text-stone-700 hover:bg-stone-50"
                    >
                      Open
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {notice && (
            <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {notice}
            </p>
          )}
          {error && (
            <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          )}
          {pendingFromAdmin.map((a) => (
            <div
              key={a.id}
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              <span>
                An admin added <strong>{a.address}</strong> as one of your
                addresses. Is it yours?
              </span>
              <span className="flex gap-2">
                <button
                  type="button"
                  className="rounded-md bg-stone-900 px-2.5 py-1 font-semibold text-white"
                  onClick={() =>
                    void api
                      .confirmMyAlias(a.id)
                      .then(() => {
                        setNotice(`${a.address} confirmed.`);
                        load();
                      })
                      .catch((err) => setError(errorMessage(err)))
                  }
                >
                  Yes, this is my address
                </button>
                <button
                  type="button"
                  className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-semibold"
                  onClick={() =>
                    void api
                      .removeMyAlias(a.id)
                      .then(load)
                      .catch((err) => setError(errorMessage(err)))
                  }
                >
                  No
                </button>
              </span>
            </div>
          ))}
          <details className="mt-3">
            <summary className="cursor-pointer text-xs font-medium text-stone-600">
              My other email addresses (
              {aliases.filter((a) => a.status === "confirmed").length})
            </summary>
            <div className="mt-2 space-y-1">
              {aliases.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between text-xs"
                >
                  <span>
                    {a.address}
                    {a.status !== "confirmed" && (
                      <span className="ml-1.5 text-amber-800">
                        {a.status === "pending" ? "Pending confirmation" : a.status}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${a.address}`}
                    className="p-1 text-stone-400 hover:text-red-600"
                    onClick={() =>
                      void api
                        .removeMyAlias(a.id)
                        .then(load)
                        .catch((err) => setError(errorMessage(err)))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <form
                className="flex flex-wrap gap-2 pt-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  void api
                    .addMyAlias(addr)
                    .then(() => {
                      setNotice(
                        `We emailed ${addr}. Open the link in that email to confirm it.`,
                      );
                      setAddr("");
                      load();
                    })
                    .catch((err) => setError(errorMessage(err)));
                }}
              >
                <input
                  aria-label="Another address"
                  value={addr}
                  onChange={(e) => setAddr(e.target.value)}
                  placeholder="me@gmail.com"
                  className="min-w-[200px] flex-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={!addr}
                  className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Add address
                </button>
              </form>
            </div>
          </details>
          {staff && (
            <div className="mt-3">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-semibold text-stone-800 hover:text-stone-950"
                onClick={() => setHeldOpen((o) => !o)}
              >
                <span>Held mail ({heldCount})</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${heldOpen ? "rotate-180" : ""}`}
                />
              </button>
              {heldOpen && (
                <div className="mt-2">
                  <HeldMailList
                    people={people}
                    meId={user.id}
                    onOpenSession={onOpenSession}
                    onChanged={load}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
