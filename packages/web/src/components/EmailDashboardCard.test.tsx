// @vitest-environment happy-dom
import type { UserDto } from "@halley/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = {
  myAliases: vi.fn(),
  heldEmails: vi.fn(),
  waitingEmails: vi.fn(),
  emailPeople: vi.fn(),
  confirmMyAlias: vi.fn(),
  removeMyAlias: vi.fn(),
  addMyAlias: vi.fn(),
};
vi.mock("../api.js", () => ({ api }));
vi.mock("./EmailAdminPanel.js", () => ({
  HeldMailList: () => <div>held list</div>,
}));

const { EmailDashboardCard } = await import("./EmailDashboardCard.js");

const user = (over: Partial<UserDto> = {}) =>
  ({
    id: "u1",
    email: "office@church.org",
    name: "Linda",
    isAdmin: false,
    isStaffEditor: false,
    ...over,
  }) as UserDto;
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

describe("EmailDashboardCard", () => {
  beforeEach(() => {
    api.heldEmails.mockResolvedValue({ held: [] });
    api.waitingEmails.mockResolvedValue({ waiting: [] });
    api.emailPeople.mockResolvedValue({ users: [] });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("is hidden when email requests are not switched on", async () => {
    api.myAliases.mockResolvedValue({ aliases: [], mailbox: null });
    const { container } = render(
      <EmailDashboardCard
        user={user({ isAdmin: true })}
        onOpenSession={() => {}}
      />,
    );
    await flush();
    expect(container.innerHTML).toBe("");
  });

  it("is one collapsed line with the address when there is nothing to act on, and opens on click", async () => {
    api.myAliases.mockResolvedValue({
      aliases: [],
      mailbox: "halley@church.org",
    });
    render(<EmailDashboardCard user={user()} onOpenSession={() => {}} />);
    await flush();
    const toggle = screen.getByRole("button", { name: /Email requests/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("halley@church.org");
    expect(screen.queryByText(/My other email addresses/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/My other email addresses/)).toBeTruthy();
  });

  it("opens by itself when staff have held mail or an admin-added address needs confirming", async () => {
    api.myAliases.mockResolvedValue({
      aliases: [],
      mailbox: "halley@church.org",
    });
    api.heldEmails.mockResolvedValue({ held: [{ id: "h1" }, { id: "h2" }] });
    render(
      <EmailDashboardCard
        user={user({ isStaffEditor: true })}
        onOpenSession={() => {}}
      />,
    );
    await flush();
    expect(
      screen
        .getByRole("button", { name: /Email requests/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("2 held")).toBeTruthy();
    cleanup();

    api.myAliases.mockResolvedValue({
      aliases: [
        {
          id: "a1",
          address: "linda@gmail.com",
          status: "pending",
          proposedByAdmin: true,
        },
      ],
      mailbox: "halley@church.org",
    });
    render(<EmailDashboardCard user={user()} onOpenSession={() => {}} />);
    await flush();
    expect(
      screen
        .getByRole("button", { name: /Email requests/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText(/Is it yours\?/)).toBeTruthy();
  });

  it("lists emails waiting for review, published sessions included, and opens one", async () => {
    api.myAliases.mockResolvedValue({ aliases: [], mailbox: "halley@church.org" });
    api.waitingEmails.mockResolvedValue({
      waiting: [
        { sessionId: "s1", title: "Weekly Updates 11/23", status: "published", count: 2, outsiders: 1, latestAt: "2026-12-01T10:00:00Z" },
        { sessionId: "s2", title: "Picnic", status: "active", count: 1, outsiders: 0, latestAt: "2026-12-01T09:00:00Z" },
      ],
    });
    const opened: Array<[string, unknown]> = [];
    render(<EmailDashboardCard user={user()} onOpenSession={(id, opts) => opened.push([id, opts])} />);
    await flush();
    expect(screen.getByRole("button", { name: /Email requests/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("3 waiting")).toBeTruthy();
    expect(screen.getByText(/· published/)).toBeTruthy();
    expect(screen.getByText(/2 emails \(1 from outside\)/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    expect(opened).toEqual([["s1", { openEmailReview: true }]]); // straight to the Review window
  });
});
