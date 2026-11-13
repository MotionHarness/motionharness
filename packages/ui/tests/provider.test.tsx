// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UiProvider, UiSurface } from "../src/provider.js";
import { Button } from "../src/components/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../src/components/dialog.js";

afterEach(cleanup);

it("owns a themed portal and accepts host-supplied labels", () => {
  const { rerender, unmount } = render(
    <UiProvider theme="dark" labels={{ close: "关闭" }}>
      <UiSurface><Dialog open><DialogContent><DialogTitle>示例</DialogTitle><DialogDescription>说明</DialogDescription></DialogContent></Dialog></UiSurface>
    </UiProvider>,
  );
  expect(screen.getByRole("button", { name: "关闭" })).toBeTruthy();
  expect(document.querySelector("[data-mh-ui-portal]")?.getAttribute("data-mh-ui-theme")).toBe("dark");
  rerender(
    <UiProvider theme="light" labels={{ close: "Close" }}>
      <UiSurface><Dialog open><DialogContent><DialogTitle>Example</DialogTitle><DialogDescription>Details</DialogDescription></DialogContent></Dialog></UiSurface>
    </UiProvider>,
  );
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  expect(document.querySelector("[data-mh-ui-portal]")?.getAttribute("data-mh-ui-theme")).toBe("light");
  unmount();
  expect(document.querySelector("[data-mh-ui-portal]")).toBeNull();
});

it("uses an external portal without owning or removing it", () => {
  const portal = document.createElement("div");
  portal.dataset.mhUi = "";
  portal.dataset.mhUiTheme = "dark";
  document.body.append(portal);
  const { unmount } = render(
    <UiProvider portalContainer={portal} labels={{ close: "Done" }}>
      <UiSurface><Dialog open><DialogContent><DialogTitle>Example</DialogTitle><DialogDescription>Details</DialogDescription></DialogContent></Dialog></UiSurface>
    </UiProvider>,
  );
  expect(portal.contains(screen.getByRole("dialog"))).toBe(true);
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  unmount();
  expect(portal.isConnected).toBe(true);
  portal.remove();
});

it("restores focus when a controlled dialog closes", async () => {
  function Example() {
    const [open, setOpen] = useState(false);
    return <UiProvider><UiSurface><Button onClick={() => setOpen(true)}>Open</Button><Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Export</DialogTitle><DialogDescription>Configure</DialogDescription></DialogContent></Dialog></UiSurface></UiProvider>;
  }
  render(<Example />);
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);
  await waitFor(() => expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true));
  act(() => fireEvent.click(screen.getByRole("button", { name: "Close" })));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});
