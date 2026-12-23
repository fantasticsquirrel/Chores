import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import App from "./App";
import { apiClient, type ChoreTransaction } from "./api";

const bonusTransaction: ChoreTransaction = {
  id: 41,
  child_id: 11,
  amount_cents: 250,
  type: "BONUS",
  memo: "Great teamwork",
  created_at: "2026-09-05T10:00:00Z",
};

describe("Chore finance page", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "listChildBalances").mockResolvedValue([
      { child_id: 11, child_name: "Riley", balance_cents: 500 },
    ]);
    vi.spyOn(apiClient, "listChoreTransactions").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the approved child's ledger without fetching another child's history", async () => {
    vi.mocked(apiClient.listChildBalances).mockResolvedValue([
      { child_id: 11, child_name: "Riley", balance_cents: 500 },
      { child_id: 12, child_name: "Robin", balance_cents: 1200 },
    ]);
    render(
      <MemoryRouter initialEntries={["/parent/money?childId=12"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: "Robin’s history" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(apiClient.listChoreTransactions).toHaveBeenCalledWith(12),
    );
    expect(apiClient.listChoreTransactions).not.toHaveBeenCalledWith(11);
  });

  it("records a bonus with the existing payload and saving state", async () => {
    let resolveCreate: (transaction: ChoreTransaction) => void = () =>
      undefined;
    const createChoreTransaction = vi
      .spyOn(apiClient, "createChoreTransaction")
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveCreate = resolve;
          }),
      );

    render(
      <MemoryRouter initialEntries={["/parent/money"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Record payment for Riley" }),
    ).toBeVisible();
    expect(
      screen.getByRole("list", { name: "Child balances" }),
    ).toHaveTextContent("Riley");
    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "BONUS" },
    });
    fireEvent.change(screen.getByLabelText("Amount ($)"), {
      target: { value: "2.50" },
    });
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "Great teamwork" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    expect(
      await screen.findByRole("button", { name: "Saving..." }),
    ).toBeDisabled();
    expect(createChoreTransaction).toHaveBeenCalledWith({
      child_id: 11,
      amount_cents: 250,
      type: "BONUS",
      memo: "Great teamwork",
    });

    await act(async () => resolveCreate(bonusTransaction));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record" })).toBeEnabled(),
    );
  });

  it("shows recipient, selected state and payment effect without claiming a transfer", async () => {
    vi.mocked(apiClient.listChildBalances).mockResolvedValue([
      { child_id: 11, child_name: "Riley", balance_cents: 500 },
      { child_id: 12, child_name: "Robin", balance_cents: 750 },
    ]);
    render(
      <MemoryRouter initialEntries={["/parent/money"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Robin, $7.50" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Record payment for Robin" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Robin’s history" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Robin, $7.50, selected" }),
    ).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Amount ($)"), {
      target: { value: "2.50" },
    });
    expect(
      screen.getByText("Amount owed: $7.50 → $5.00 after this payment."),
    ).toBeVisible();
    expect(screen.getByText(/It does not transfer money/)).toBeVisible();
  });

  it("keeps finance mutations hidden from child sessions", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 21,
        household_id: 1,
        email: "riley@example.com",
        role: "CHILD",
        is_household_owner: false,
        child_id: 11,
      },
      csrf_token: null,
    });

    render(
      <MemoryRouter initialEntries={["/child/history"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Money & History" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Record payment for Riley" }),
    ).not.toBeInTheDocument();
  });
});
