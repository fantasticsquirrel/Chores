import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import App from "./App";
import {
  ApiClientError,
  apiClient,
  type SubmissionReview,
  type SubmissionsPage,
} from "./api";

function submissionsPage(
  items: SubmissionReview[],
  nextCursor: string | null = null,
): SubmissionsPage {
  return { items, next_cursor: nextCursor };
}

describe("Parent submission review page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads and displays pending submissions", async () => {
    const listSubmissionsSpy = vi.spyOn(apiClient, "listSubmissionsPage");
    listSubmissionsSpy.mockResolvedValue(
      submissionsPage([
        {
          id: 8,
          child_id: 1,
          child_name: "Maya",
          for_date: "2026-02-23",
          status: "PENDING",
          items: [
            {
              id: 21,
              chore_id: 12,
              chore_name: "Dishes",
              chore_reward_cents: 300,
              status: "PENDING",
            },
          ],
        },
      ]),
    );

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Maya")).toBeVisible();
    expect(screen.getByText("Dishes")).toBeVisible();
    expect(screen.queryByText(/Potential/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/\$/u)).not.toBeInTheDocument();
    expect(listSubmissionsSpy).toHaveBeenCalledWith({
      status: "PENDING",
      limit: 10,
      cursor: undefined,
    });
  });

  it("replaces queue rows only after explicit bounded navigation", async () => {
    const first = submissionsPage(
      [
        {
          id: 8,
          child_id: 1,
          child_name: "Maya",
          for_date: "2026-02-23",
          status: "PENDING",
          items: [],
        },
      ],
      "next-submissions",
    );
    const second = submissionsPage([
      {
        id: 9,
        child_id: 2,
        child_name: "Riley",
        for_date: "2026-02-24",
        status: "PENDING",
        items: [],
      },
    ]);
    const listSubmissions = vi
      .spyOn(apiClient, "listSubmissionsPage")
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(first);

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Maya")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Previous submissions" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next submissions" }));

    expect(await screen.findByText("Riley")).toBeVisible();
    expect(screen.queryByText("Maya")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Next submissions" }),
    ).toBeDisabled();
    expect(listSubmissions).toHaveBeenNthCalledWith(2, {
      status: "PENDING",
      limit: 10,
      cursor: "next-submissions",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Previous submissions" }),
    );
    expect(await screen.findByText("Maya")).toBeVisible();
    expect(screen.queryByText("Riley")).not.toBeInTheDocument();
  });

  it("approves all items for a submission and refreshes", async () => {
    const listSubmissionsSpy = vi.spyOn(apiClient, "listSubmissionsPage");
    listSubmissionsSpy
      .mockResolvedValueOnce(
        submissionsPage([
          {
            id: 8,
            child_id: 1,
            child_name: "Maya",
            for_date: "2026-02-23",
            status: "PENDING",
            items: [
              {
                id: 21,
                chore_id: 12,
                chore_name: "Dishes",
                chore_reward_cents: 300,
                status: "PENDING",
              },
            ],
          },
        ]),
      )
      .mockResolvedValueOnce(submissionsPage([]));
    const approveSubmissionSpy = vi.spyOn(apiClient, "approveSubmission");
    approveSubmissionSpy.mockResolvedValue({
      id: 8,
      child_id: 1,
      child_name: "Maya",
      for_date: "2026-02-23",
      status: "APPROVED",
      items: [],
    });

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Maya");
    fireEvent.click(screen.getByRole("button", { name: "Approve All" }));

    await waitFor(() => expect(approveSubmissionSpy).toHaveBeenCalledWith(8));
    expect(
      await screen.findByText("No pending submissions on this page."),
    ).toBeVisible();
    expect(listSubmissionsSpy).toHaveBeenCalledTimes(2);
  });

  it("decides an individual item and refreshes", async () => {
    const listSubmissionsSpy = vi.spyOn(apiClient, "listSubmissionsPage");
    listSubmissionsSpy
      .mockResolvedValueOnce(
        submissionsPage([
          {
            id: 8,
            child_id: 1,
            child_name: "Maya",
            for_date: "2026-02-23",
            status: "PENDING",
            items: [
              {
                id: 21,
                chore_id: 12,
                chore_name: "Dishes",
                chore_reward_cents: 300,
                status: "PENDING",
              },
            ],
          },
        ]),
      )
      .mockResolvedValueOnce(
        submissionsPage([
          {
            id: 8,
            child_id: 1,
            child_name: "Maya",
            for_date: "2026-02-23",
            status: "PENDING",
            items: [
              {
                id: 21,
                chore_id: 12,
                chore_name: "Dishes",
                chore_reward_cents: 300,
                status: "REJECTED",
              },
            ],
          },
        ]),
      );
    const decideSubmissionItemSpy = vi.spyOn(apiClient, "decideSubmissionItem");
    decideSubmissionItemSpy.mockResolvedValue({
      id: 8,
      child_id: 1,
      child_name: "Maya",
      for_date: "2026-02-23",
      status: "PENDING",
      items: [
        {
          id: 21,
          chore_id: 12,
          chore_name: "Dishes",
          chore_reward_cents: 300,
          status: "REJECTED",
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Dishes");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));

    await waitFor(() =>
      expect(decideSubmissionItemSpy).toHaveBeenCalledWith(8, 21, {
        status: "REJECTED",
      }),
    );
    expect(await screen.findByText("REJECTED")).toBeVisible();
    expect(listSubmissionsSpy).toHaveBeenCalledTimes(2);
  });

  it("shows error state when loading fails", async () => {
    vi.spyOn(apiClient, "listSubmissionsPage").mockRejectedValue(
      new ApiClientError(503, "Service unavailable", {
        detail: "Service unavailable",
      }),
    );

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load submissions: Service unavailable",
    );
  });

  it("shows an error message when approve-all action fails", async () => {
    const listSubmissionsSpy = vi.spyOn(apiClient, "listSubmissionsPage");
    listSubmissionsSpy.mockResolvedValue(
      submissionsPage([
        {
          id: 8,
          child_id: 1,
          child_name: "Maya",
          for_date: "2026-02-23",
          status: "PENDING",
          items: [
            {
              id: 21,
              chore_id: 12,
              chore_name: "Dishes",
              chore_reward_cents: 300,
              status: "PENDING",
            },
          ],
        },
      ]),
    );
    const approveSubmissionSpy = vi.spyOn(apiClient, "approveSubmission");
    approveSubmissionSpy.mockRejectedValue(
      new ApiClientError(409, "Submission was already processed", {
        detail: "Submission was already processed",
      }),
    );

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Dishes");
    fireEvent.click(screen.getByRole("button", { name: "Approve All" }));

    await waitFor(() => expect(approveSubmissionSpy).toHaveBeenCalledWith(8));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not update submission decision: Submission was already processed",
    );
    expect(listSubmissionsSpy).toHaveBeenCalledTimes(1);
  });

  it("shows an error message when an item decision action fails", async () => {
    const listSubmissionsSpy = vi.spyOn(apiClient, "listSubmissionsPage");
    listSubmissionsSpy.mockResolvedValue(
      submissionsPage([
        {
          id: 8,
          child_id: 1,
          child_name: "Maya",
          for_date: "2026-02-23",
          status: "PENDING",
          items: [
            {
              id: 21,
              chore_id: 12,
              chore_name: "Dishes",
              chore_reward_cents: 300,
              status: "PENDING",
            },
          ],
        },
      ]),
    );
    const decideSubmissionItemSpy = vi.spyOn(apiClient, "decideSubmissionItem");
    decideSubmissionItemSpy.mockRejectedValue(
      new ApiClientError(422, "Item decision is invalid", {
        detail: "Item decision is invalid",
      }),
    );

    render(
      <MemoryRouter initialEntries={["/board"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Dishes");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));

    await waitFor(() =>
      expect(decideSubmissionItemSpy).toHaveBeenCalledWith(8, 21, {
        status: "REJECTED",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not update submission decision: Item decision is invalid",
    );
    expect(listSubmissionsSpy).toHaveBeenCalledTimes(1);
  });
});
