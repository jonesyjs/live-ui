import React, { Component, useEffect, useMemo } from "react";
import { LayoutGroup } from "motion/react";
import { Renderer, StateProvider, ActionProvider, VisibilityProvider, createStateStore } from "@json-render/react";
import { catalog } from "./catalog.js";
import { registry, reportSelection, resetStagger } from "./registry.jsx";

const KNOWN = new Set(catalog.componentNames);
export const EASE = [0.22, 1, 0.36, 1];
// ?motion=off renders without animation (for screenshots and debugging).
export const MOTION_OFF = new URLSearchParams(location.search).get("motion") === "off";

// Basic checks before rendering: the agent's spec must use only catalog components.
function checkSpec(spec) {
  if (!spec || typeof spec !== "object" || !spec.root || !spec.elements) return "spec needs root and elements";
  if (!spec.elements[spec.root]) return `root "${spec.root}" is not in elements`;
  for (const [id, el] of Object.entries(spec.elements)) {
    if (!KNOWN.has(el.type)) return `element "${id}" uses unknown component "${el.type}"`;
  }
  return null;
}

class Boundary extends Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidUpdate(prev) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }); }
  render() {
    if (this.state.error) return <div className="rounded-lg bg-red-50 p-4 text-sm text-red-800">This view failed to render: {String(this.state.error.message || this.state.error)}</div>;
    return this.props.children;
  }
}

// One view stays mounted while Claude updates it, so only new or moved parts animate.
export function View({ view }) {
  const { spec, mtimeMs, file } = view;
  const store = useMemo(() => createStateStore(spec.state || {}), [file]);
  useMemo(() => resetStagger(), [mtimeMs]); // new parts in this update animate in order from the top
  useEffect(() => {
    for (const [k, v] of Object.entries(spec.state || {})) store.set(`/${k}`, v);
  }, [mtimeMs]);
  const problem = checkSpec(spec);
  if (problem) return <div className="rounded-lg bg-red-50 p-4 text-sm text-red-800">{file}: {problem}</div>;
  return (
    <Boundary resetKey={mtimeMs}>
      <StateProvider store={store}>
        <VisibilityProvider>
          <ActionProvider handlers={{ select: (p) => reportSelection(p || {}) }}>
            <LayoutGroup>
              <Renderer spec={spec} registry={registry} />
            </LayoutGroup>
          </ActionProvider>
        </VisibilityProvider>
      </StateProvider>
    </Boundary>
  );
}

