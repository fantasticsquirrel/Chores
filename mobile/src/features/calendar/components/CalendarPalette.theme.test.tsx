import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Pressable, StyleSheet, Text } from "react-native";

import {
  applyThemeColors,
  colors,
  themeIds,
  type ThemeId,
} from "../../../styles/colors";
import { contrastRatio } from "../../../test/contrast";
import { ThemeProvider, useTheme } from "../../../theme/ThemeContext";
import { CalendarSearchControls } from "./CalendarScreenControls";
import { calendarViewStyles } from "./CalendarViews.styles";
import { EditorField } from "../editor/EditorControls";
import { createEditorStyles } from "../editor/styles";
import { calendarStyles, refreshCalendarStyles } from "../styles";

function apply(theme: ThemeId) {
  applyThemeColors(theme);
  refreshCalendarStyles();
}

afterEach(() => apply("paper-pine"));

function LivePaletteHarness() {
  const { definition, setTheme } = useTheme();
  const editorStyles = createEditorStyles(definition.colors);
  return (
    <>
      <Text style={calendarViewStyles.clockStatusText}>Current time</Text>
      <CalendarSearchControls
        draft=""
        search=""
        setDraft={jest.fn()}
        setSearch={jest.fn()}
      />
      <EditorField
        label="Title"
        onChange={jest.fn()}
        placeholder="Family dinner"
        styles={editorStyles}
        value=""
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => setTheme("orbit-club")}
      >
        <Text>Use Orbit Club</Text>
      </Pressable>
    </>
  );
}

describe.each(themeIds)("native Calendar palette: %s", (theme) => {
  it("refreshes authenticated view colors with readable palette pairings", () => {
    apply(theme);

    expect(calendarViewStyles.clockStatusText.color).toBe(colors.textSubtle);
    expect(calendarStyles.eyebrow.color).toBe(colors.textSubtle);
    expect(
      contrastRatio(calendarStyles.eyebrow.color, colors.surface),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        calendarStyles.chipTextSelected.color,
        calendarStyles.chipSelected.backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const editorStyles = createEditorStyles(colors);
    expect(
      contrastRatio(
        editorStyles.buttonText.color,
        editorStyles.button.backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("uses the current subtle text color for authenticated placeholders", () => {
    apply(theme);
    const editorStyles = createEditorStyles(colors);
    render(
      <>
        <CalendarSearchControls
          draft=""
          search=""
          setDraft={jest.fn()}
          setSearch={jest.fn()}
        />
        <EditorField
          label="Title"
          onChange={jest.fn()}
          placeholder="Family dinner"
          styles={editorStyles}
          value=""
        />
      </>,
    );

    for (const input of [
      screen.getByLabelText("Search calendar"),
      screen.getByLabelText("Title"),
    ]) {
      expect(input.props.placeholderTextColor).toBe(colors.textSubtle);
      expect(
        contrastRatio(
          input.props.placeholderTextColor,
          StyleSheet.flatten(input.props.style).backgroundColor,
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

it("updates mounted authenticated Calendar controls when the theme changes", () => {
  apply("paper-pine");
  render(
    <ThemeProvider>
      <LivePaletteHarness />
    </ThemeProvider>,
  );

  fireEvent.press(screen.getByRole("button", { name: "Use Orbit Club" }));

  expect(
    StyleSheet.flatten(screen.getByText("Current time").props.style).color,
  ).toBe(colors.textSubtle);
  expect(
    screen.getByLabelText("Search calendar").props.placeholderTextColor,
  ).toBe(colors.textSubtle);
  expect(screen.getByLabelText("Title").props.placeholderTextColor).toBe(
    colors.textSubtle,
  );
});
