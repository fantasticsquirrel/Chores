import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import App from "./App";
import { apiClient, type RecipeDetail, type RecipeSummary } from "./api";

const category = {
  id: 1,
  household_id: 1,
  owner_user_id: 1,
  name: "Dinner",
  color: "#f97316",
};
const tag = { id: 2, household_id: 1, owner_user_id: 1, name: "Quick" };
const recipe: RecipeDetail = {
  id: 10,
  household_id: 1,
  owner_user_id: 1,
  creator_label: "Parent #1",
  parent_recipe_id: null,
  title: "Pancakes",
  description: "Weekend breakfast",
  photo_url: "https://example.com/pancakes.jpg",
  source_name: "Family card",
  source_url: null,
  prep_minutes: 10,
  cook_minutes: 15,
  servings: 4,
  yield_quantity: null,
  yield_unit: "",
  rating: 5,
  favorite: true,
  notes: "Rest batter.",
  archived_at: null,
  categories: [category],
  tags: [tag],
  ingredient_count: 1,
  feedback_summary: { average_rating: 4, rating_count: 2 },
  ingredients: [
    {
      id: 100,
      recipe_id: 10,
      position: 1,
      group_name: "Batter",
      quantity: 2,
      unit: "cup",
      item: "flour",
      preparation: "",
      note: "",
      is_optional: false,
    },
  ],
  steps: [
    {
      id: 200,
      recipe_id: 10,
      position: 1,
      section: "Cook",
      instruction: "Cook with flour on a hot griddle.",
      ingredient_position_refs: [1],
      ingredient_ids: [100],
    },
  ],
  components: [],
  variants: [
    {
      id: 11,
      household_id: 1,
      owner_user_id: 1,
      parent_recipe_id: 10,
      title: "Blueberry Pancakes",
      description: "",
      photo_url: null,
      source_name: "",
      source_url: null,
      prep_minutes: null,
      cook_minutes: null,
      servings: 4,
      yield_quantity: null,
      yield_unit: "",
      rating: null,
      favorite: false,
      notes: "",
      archived_at: null,
      categories: [],
      tags: [],
      ingredient_count: 0,
      feedback_summary: { average_rating: null, rating_count: 0 },
    },
  ],
  core_recipe: null,
  feedback: [
    {
      id: 500,
      recipe_id: 10,
      household_id: 1,
      reviewer_type: "PARENT",
      parent_user_id: 1,
      child_id: null,
      reviewer_name: "Parent #1",
      rating: 5,
      verdict: "Loved it",
      notes: "Make again.",
      created_at: "2026-06-14T00:00:00Z",
    },
    {
      id: 501,
      recipe_id: 10,
      household_id: 1,
      reviewer_type: "CHILD",
      parent_user_id: null,
      child_id: 7,
      reviewer_name: "Kid",
      rating: 3,
      verdict: "Okay",
      notes: "Less spice.",
      created_at: "2026-06-14T00:00:00Z",
    },
  ],
};

function mockRecipeApi(recipes: RecipeSummary[] = [recipe]): void {
  vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
    modules: [
      { key: "chores", name: "Chores", description: "" },
      { key: "recipes", name: "Recipes", description: "", can_manage: true },
    ],
  });
  vi.spyOn(apiClient, "listRecipeCategories").mockResolvedValue([category]);
  vi.spyOn(apiClient, "listRecipeTags").mockResolvedValue([tag]);
  vi.spyOn(apiClient, "listRecipes").mockResolvedValue(recipes);
  vi.spyOn(apiClient, "listRecipesPage").mockResolvedValue({
    items: recipes,
    next_cursor: null,
  });
  vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
    user: {
      id: 1,
      household_id: 1,
      email: "parent@example.com",
      role: "PARENT",
      is_household_owner: false,
    },
    csrf_token: "token",
  });
  vi.spyOn(apiClient, "listChildren").mockResolvedValue([
    { id: 7, household_id: 1, name: "Kid", active: true },
  ]);
  vi.spyOn(apiClient, "upsertRecipeFeedback").mockResolvedValue(
    recipe.feedback[0],
  );
  vi.spyOn(apiClient, "duplicateRecipe").mockResolvedValue({
    ...recipe,
    id: 12,
    title: "Pancakes Variant",
    parent_recipe_id: 10,
    variants: [],
  });
  vi.spyOn(apiClient, "deleteRecipe").mockResolvedValue(undefined);
  vi.spyOn(apiClient, "getRecipe").mockResolvedValue(recipe);
  vi.spyOn(apiClient, "scaleRecipe").mockResolvedValue({
    recipe_id: 10,
    base_servings: 4,
    target_servings: 8,
    factor: 2,
    warnings: [],
    ingredients: [{ ...recipe.ingredients[0], scaled_quantity: 4 }],
    steps: [
      {
        ...recipe.steps[0],
        scaled_instruction:
          "Cook with flour on a hot griddle. Uses: 4 cup flour.",
        linked_ingredients: [{ ...recipe.ingredients[0], scaled_quantity: 4 }],
      },
    ],
  });
}

describe("Recipe organizer page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders parent-owned recipes with filters and links to a standalone cooking detail page", async () => {
    mockRecipeApi();

    render(
      <MemoryRouter initialEntries={["/recipes"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Recipe Organizer" }),
    ).toBeVisible();
    expect(screen.queryByText("Household Cookbook")).not.toBeInTheDocument();
    expect(await screen.findByText("Pancakes")).toBeVisible();
    expect(screen.getByRole("img", { name: "Pancakes" })).toHaveAttribute(
      "src",
      "https://example.com/pancakes.jpg",
    );
    expect(screen.getByText("Dinner")).toBeVisible();
    expect(screen.getByText("#Quick")).toBeVisible();

    fireEvent.click(screen.getByRole("link", { name: "View Recipe" }));
    await waitFor(() => expect(apiClient.getRecipe).toHaveBeenCalledWith(10));
    expect(
      await screen.findByRole("heading", { name: "Pancakes" }),
    ).toBeVisible();
    expect(screen.getByText("Added by Parent #1.")).toBeVisible();
    expect(screen.getByText("Default servings: 4")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Scaled Servings"), {
      target: { value: "8" },
    });
    await waitFor(() =>
      expect(apiClient.scaleRecipe).toHaveBeenCalledWith(10, {
        targetServings: 8,
      }),
    );
    expect(screen.getByLabelText("Scale Multiplier")).toHaveValue(2);
    await waitFor(() =>
      expect(screen.getAllByText("4 cup flour").length).toBeGreaterThan(0),
    );
    expect(
      screen.getAllByText(
        "Cook with flour on a hot griddle. Uses: 4 cup flour.",
      ).length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("Recipe tools", { selector: "summary" }));
    expect(
      screen.getByRole("heading", { name: "Recipe Variants" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Blueberry Pancakes" }),
    ).toHaveAttribute("href", "/recipes/11");
    expect(
      screen.getByRole("heading", { name: "Family Feedback" }),
    ).toBeVisible();
    expect(
      screen.getByText("Average family rating: 4 (2 ratings)"),
    ).toBeVisible();
    expect(
      screen.getByText(/Parent #1: 5\/5 Loved it Make again\./),
    ).toBeVisible();
    const printSpy = vi
      .spyOn(window, "print")
      .mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
    expect(printSpy).toHaveBeenCalledOnce();

    fireEvent.change(screen.getByLabelText("Feedback For"), {
      target: { value: "CHILD" },
    });
    fireEvent.change(screen.getByLabelText("Family Rating"), {
      target: { value: "4" },
    });
    fireEvent.change(screen.getByLabelText("Verdict"), {
      target: { value: "Good" },
    });
    fireEvent.change(screen.getByLabelText("Feedback Notes"), {
      target: { value: "Needs syrup." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Feedback" }));
    await waitFor(() =>
      expect(apiClient.upsertRecipeFeedback).toHaveBeenCalledWith(
        10,
        expect.objectContaining({
          reviewer_type: "CHILD",
          child_id: 7,
          rating: 4,
          verdict: "Good",
          notes: "Needs syrup.",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Variant" }));
    await waitFor(() =>
      expect(apiClient.duplicateRecipe).toHaveBeenCalledWith(10, {
        title: "Pancakes Variant",
        as_variant: true,
      }),
    );

    vi.mocked(apiClient.scaleRecipe).mockResolvedValueOnce({
      recipe_id: 10,
      base_servings: 4,
      target_servings: 6,
      factor: 1.5,
      warnings: [],
      ingredients: [{ ...recipe.ingredients[0], scaled_quantity: 3 }],
      steps: [],
    });
    fireEvent.change(screen.getByLabelText("Scale Multiplier"), {
      target: { value: "1.5" },
    });
    await waitFor(() =>
      expect(apiClient.scaleRecipe).toHaveBeenLastCalledWith(10, {
        scaleFactor: 1.5,
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Scaled Servings")).toHaveValue(6),
    );
  });

  it("starts with search and favorites and keeps import and editing focused", async () => {
    mockRecipeApi([]);
    render(
      <MemoryRouter initialEntries={["/recipes"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: "Your cookbook is empty" });
    expect(screen.getByLabelText("Favorites only")).toBeVisible();
    expect(
      screen.queryByLabelText("Import Recipe URL"),
    ).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Import Recipe" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Import Recipe" });
    expect(within(dialog).getByLabelText("Import Recipe URL")).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText("Import Recipe URL"), {
      target: { value: "https://example.test/soup" },
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    expect(screen.getByLabelText("Import Recipe URL")).toHaveValue(
      "https://example.test/soup",
    );
  });

  it("shows one recipe page at a time with bounded navigation", async () => {
    mockRecipeApi();
    const secondRecipe = { ...recipe, id: 12, title: "Tomato Soup" };
    const listRecipes = vi.mocked(apiClient.listRecipesPage);
    listRecipes
      .mockReset()
      .mockResolvedValueOnce({
        items: [recipe],
        next_cursor: "next-recipes",
      })
      .mockResolvedValueOnce({ items: [secondRecipe], next_cursor: null })
      .mockResolvedValueOnce({
        items: [recipe],
        next_cursor: "next-recipes",
      });

    render(
      <MemoryRouter initialEntries={["/recipes"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Pancakes")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Previous recipes" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next recipes" }));

    expect(await screen.findByText("Tomato Soup")).toBeVisible();
    expect(screen.queryByText("Pancakes")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Next recipes" })).toBeDisabled();
    expect(listRecipes).toHaveBeenNthCalledWith(2, {
      limit: 12,
      cursor: "next-recipes",
    });

    fireEvent.click(screen.getByRole("button", { name: "Previous recipes" }));
    expect(await screen.findByText("Pancakes")).toBeVisible();
    expect(screen.queryByText("Tomato Soup")).not.toBeInTheDocument();
  });

  it("never shows an empty cookbook while the initial recipes are pending", async () => {
    mockRecipeApi([]);
    vi.mocked(apiClient.listRecipesPage).mockImplementation(
      () => new Promise(() => {}),
    );
    render(
      <MemoryRouter initialEntries={["/recipes"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText("Loading your cookbook…");
    expect(
      screen.queryByText("Your cookbook is empty"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("No recipes match")).not.toBeInTheDocument();
  });

  it("loads recipe cooking detail directly from its own route", async () => {
    mockRecipeApi();

    render(
      <MemoryRouter initialEntries={["/recipes/10"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Pancakes" }),
    ).toBeVisible();
    expect(screen.getByText("Added by Parent #1.")).toBeVisible();
    expect(apiClient.getRecipe).toHaveBeenCalledWith(10);
    expect(screen.getAllByText("Rest batter.").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("link", { name: "Back to Recipes" }),
    ).toHaveAttribute("href", "/recipes");
  });

  it("requires typing the recipe title before deleting a recipe", async () => {
    mockRecipeApi();

    render(
      <MemoryRouter initialEntries={["/recipes/10"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Pancakes" }),
    ).toBeVisible();
    expect(screen.getByText("Added by Parent #1.")).toBeVisible();
    fireEvent.click(screen.getByText("Recipe tools", { selector: "summary" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Recipe" }));
    expect(
      screen.getByRole("dialog", { name: "Delete recipe confirmation" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Permanently Delete" }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type recipe title to delete"), {
      target: { value: "Pancakes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Permanently Delete" }));
    await waitFor(() =>
      expect(apiClient.deleteRecipe).toHaveBeenCalledWith(10),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Recipe Organizer" }),
      ).toBeVisible(),
    );
  });

  it("shows household recipes read-only to a parent who did not create them", async () => {
    mockRecipeApi();
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "other@example.com",
        role: "PARENT",
        is_household_owner: false,
      },
      csrf_token: "token",
    });

    render(
      <MemoryRouter initialEntries={["/recipes/10"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Pancakes" }),
    ).toBeVisible();
    expect(screen.getByText("Added by Parent #1.")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Edit Recipe" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete Recipe" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Recipe tools", { selector: "summary" }));
    expect(
      screen.getByText(
        /Only the creator or a household admin can edit this recipe/u,
      ),
    ).toBeVisible();
  });

  it("lets a view-only parent search and cook without mounting direct-link mutation dialogs", async () => {
    mockRecipeApi();
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        { key: "recipes", name: "Recipes", description: "", can_manage: false },
      ],
    });
    render(
      <MemoryRouter initialEntries={["/recipes?recipeTask=new"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: "Recipe Organizer" });
    expect(screen.getByLabelText("Search")).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "Recipe Editor" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "New Recipe" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Import Recipe" }),
    ).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("link", { name: "View Recipe" }));
    expect(
      await screen.findByRole("button", { name: "Start Cooking" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Export PDF" })).toBeVisible();
    fireEvent.click(screen.getByText("Recipe tools", { selector: "summary" }));
    for (const name of [
      "Edit Recipe",
      "Delete Recipe",
      "Add Variant",
      "Save Feedback",
    ])
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(apiClient.listChildren).not.toHaveBeenCalled();
  });

  it.each(["save", "refresh"])(
    "keeps newer editor changes when the submitted recipe's %s is pending",
    async (pendingPhase) => {
      mockRecipeApi([]);
      let finishSave!: (saved: RecipeDetail) => void;
      vi.spyOn(apiClient, "createRecipe").mockImplementation(
        () =>
          new Promise((resolve) => {
            finishSave = resolve;
          }),
      );
      render(
        <MemoryRouter initialEntries={["/recipes"]}>
          <App />
        </MemoryRouter>,
      );
      await screen.findByRole("heading", { name: "Your cookbook is empty" });
      let finishRefresh!: (page: {
        items: RecipeSummary[];
        next_cursor: string | null;
      }) => void;
      vi.mocked(apiClient.listRecipesPage).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve;
          }),
      );
      fireEvent.click(screen.getByRole("button", { name: "New Recipe" }));
      const editor = within(
        screen.getByRole("dialog", { name: "Recipe Editor" }),
      );
      fireEvent.change(editor.getByLabelText("Title"), {
        target: { value: "Pancakes" },
      });
      fireEvent.change(editor.getByLabelText("Ingredient Item"), {
        target: { value: "flour" },
      });
      fireEvent.change(editor.getByLabelText("Step Instruction"), {
        target: { value: "Cook on a hot griddle." },
      });
      fireEvent.click(editor.getByRole("button", { name: "Save Recipe" }));
      expect(apiClient.createRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Pancakes",
          ingredients: [expect.objectContaining({ item: "flour" })],
        }),
      );
      if (pendingPhase === "refresh") {
        await act(async () => {
          finishSave(recipe);
        });
        expect(apiClient.listRecipesPage).toHaveBeenCalledTimes(2);
      }
      fireEvent.change(editor.getByLabelText("Title"), {
        target: { value: "Oat Pancakes" },
      });
      fireEvent.change(editor.getByLabelText("Ingredient Item"), {
        target: { value: "oats" },
      });
      if (pendingPhase === "save") {
        await act(async () => {
          finishSave(recipe);
        });
      }
      await act(async () => {
        finishRefresh({ items: [recipe], next_cursor: null });
      });

      expect(
        screen.getByRole("dialog", { name: "Recipe Editor" }),
      ).toBeVisible();
      expect(editor.getByLabelText("Title")).toHaveValue("Oat Pancakes");
      expect(editor.getByLabelText("Ingredient Item")).toHaveValue("oats");
      expect(editor.getByRole("button", { name: "Save Recipe" })).toBeEnabled();
      expect(apiClient.createRecipe).toHaveBeenCalledTimes(1);
      expect(apiClient.getRecipe).not.toHaveBeenCalled();
    },
  );

  it("creates a recipe for the household cookbook", async () => {
    mockRecipeApi([]);
    const createRecipeSpy = vi
      .spyOn(apiClient, "createRecipe")
      .mockResolvedValue(recipe);

    render(
      <MemoryRouter initialEntries={["/recipes"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "Recipe Organizer" });
    fireEvent.click(screen.getByRole("button", { name: "New Recipe" }));
    const editor = screen.getByRole("dialog", { name: "Recipe Editor" });
    expect(editor).not.toBeNull();
    fireEvent.change(within(editor as HTMLElement).getByLabelText("Title"), {
      target: { value: "Pancakes" },
    });
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Recipe Photo URL"),
      { target: { value: "https://example.com/pancakes.jpg" } },
    );
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Default Servings"),
      { target: { value: "4" } },
    );
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Ingredient Item"),
      { target: { value: "flour" } },
    );
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Ingredient Quantity"),
      { target: { value: "2" } },
    );
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Ingredient Unit"),
      { target: { value: "cup" } },
    );
    fireEvent.change(
      within(editor as HTMLElement).getByLabelText("Step Instruction"),
      { target: { value: "Cook on a hot griddle." } },
    );
    fireEvent.click(
      within(editor as HTMLElement).getByRole("button", {
        name: "Save Recipe",
      }),
    );

    await waitFor(() =>
      expect(createRecipeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Pancakes",
          photo_url: "https://example.com/pancakes.jpg",
          servings: 4,
          ingredients: [
            expect.objectContaining({
              item: "flour",
              quantity: 2,
              unit: "cup",
            }),
          ],
          steps: [
            expect.objectContaining({
              instruction: "Cook on a hot griddle.",
              ingredient_position_refs: [1],
            }),
          ],
        }),
      ),
    );
    expect(
      await screen.findByRole("heading", { name: "Pancakes" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
