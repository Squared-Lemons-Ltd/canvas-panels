import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createPanelEngine,
  decodeNavigationParameter,
  definePanel,
  defineRootPanel,
  encodeNavigationParameter,
} from "../packages/canvas-panels/dist/core/index.js";

function targetFor(engine, panelId) {
  const panel = engine
    .getSnapshot()
    .panels.find((candidate) => candidate.instanceId === panelId);
  if (!panel) throw new Error(`Missing command target: ${panelId}`);
  return panel.instanceRef;
}

test("the engine starts with one permanent host-defined Root Panel", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  const studentInput = {
    name: "Ada Lovelace",
    metadata: { source: "fixture" },
  };
  const studentReference = student.reference(studentInput);
  studentInput.name = "Mutated outside Canvas";
  studentInput.metadata.source = "mutated outside Canvas";
  const engine = createPanelEngine({ root, panels: [student] });
  const snapshot = engine.getSnapshot();
  const rootId = snapshot.activePanelId;

  assert.equal(snapshot.panels.length, 1);
  assert.equal(rootId, "canvas-panel-1");
  assert.deepEqual(snapshot.panels[0], {
    instanceId: rootId,
    instanceRef: snapshot.panels[0].instanceRef,
    kind: "classes",
    title: "Classes",
    isRoot: true,
    closable: false,
    reference: root.reference,
  });
  assert.equal(snapshot.activePanelId, snapshot.panels[0].instanceId);
  assert.match(snapshot.workspaceId, /^canvas-workspace-\d+$/);
  assert.equal(snapshot.version, 0);
  assert.equal(studentReference.kind, "student");
  assert.deepEqual(studentReference.input, {
    name: "Ada Lovelace",
    metadata: { source: "fixture" },
  });
  assert.ok(Object.isFrozen(root));
  assert.ok(Object.isFrozen(student));
  assert.ok(Object.isFrozen(studentReference));
  assert.ok(Object.isFrozen(studentReference.input));
  assert.ok(Object.isFrozen(studentReference.input.metadata));
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.panels));
});

test("opening from an earlier Panel replaces its existing descendant branch", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [student] });
  const rootId = engine.getSnapshot().activePanelId;

  engine.open({
    originId: rootId,
    panel: student.reference({ name: "Ada Lovelace" }),
  });
  const replacement = engine.open({
    originId: rootId,
    panel: student.reference({ name: "Grace Hopper" }),
  });
  const snapshot = engine.getSnapshot();

  assert.equal(replacement.status, "opened");
  assert.equal(snapshot.panels.length, 2);
  assert.deepEqual(
    snapshot.panels.map(({ title }) => title),
    ["Classes", "Grace Hopper"],
  );
  assert.equal(snapshot.activePanelId, replacement.instanceId);
});

test("a Panel registry rejects duplicate semantic Panel Kinds", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const firstStudent = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  const secondStudent = definePanel({
    kind: "student",
    title: ({ identifier }) => identifier,
  });

  assert.throws(
    () => createPanelEngine({ root, panels: [firstStudent, secondStudent] }),
    /Duplicate Panel Kind: student/,
  );
  assert.throws(
    () =>
      createPanelEngine({
        root,
        panels: [
          definePanel({
            kind: "classes",
            title: ({ name }) => name,
          }),
        ],
      }),
    /Duplicate Panel Kind: classes/,
  );
});

test("Panel references reject non-plain input objects", () => {
  class StudentInput {
    constructor(name) {
      this.name = name;
    }
  }
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });

  assert.throws(
    () => student.reference(new StudentInput("Ada Lovelace")),
    /Panel input may contain only plain objects and arrays/,
  );

  const metadata = Symbol("metadata");
  assert.throws(
    () =>
      student.reference({
        name: "Ada Lovelace",
        [metadata]: "must not be dropped",
      }),
    /Panel input may not contain symbol-keyed properties/,
  );

  const invalidKey = definePanel({
    kind: "invalid-key",
    deduplication: "reuse",
    key: () => 42,
    title: ({ name }) => name,
  });
  assert.throws(
    () => invalidKey.reference({ name: "Ada Lovelace" }),
    /Panel Keys must be non-empty strings/,
  );
});

test("one failing subscriber cannot prevent the remaining subscribers", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  let subscriberError;
  const engine = createPanelEngine({
    root,
    panels: [student],
    onSubscriberError: (error) => {
      subscriberError = error;
    },
  });
  const notifications = [];
  engine.subscribe(() => {
    notifications.push("first");
    throw new Error("first subscriber failed");
  });
  engine.subscribe(() => notifications.push("second"));

  const child = engine.open({
    originId: engine.getSnapshot().activePanelId,
    panel: student.reference({ name: "Ada Lovelace" }),
  });
  assert.equal(child.status, "opened");
  assert.deepEqual(notifications, ["first", "second"]);
  assert.equal(engine.getSnapshot().panels.length, 2);
  assert.equal(engine.getSnapshot().activePanelId, child.instanceId);
  assert.ok(subscriberError instanceof AggregateError);
  assert.match(subscriberError.message, /Panel Engine subscriber failed/);
});

test("publication notifies the subscriber set captured at its start", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [student] });
  const notifications = [];
  let unsubscribeSecond = () => {};

  engine.subscribe(() => {
    notifications.push("first");
    unsubscribeSecond();
    engine.subscribe(() => notifications.push("late"));
  });
  unsubscribeSecond = engine.subscribe(() => notifications.push("second"));

  engine.open({
    originId: engine.getSnapshot().activePanelId,
    panel: student.reference({ name: "Ada Lovelace" }),
  });

  assert.deepEqual(notifications, ["first", "second"]);
});

test("open and close publish immutable snapshots while preserving Root", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const student = definePanel({
    kind: "student",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [student] });
  const initialSnapshot = engine.getSnapshot();
  const notifications = [];
  const unsubscribe = engine.subscribe(() => {
    notifications.push(engine.getSnapshot());
  });

  const openedChild = engine.open({
    originId: initialSnapshot.panels[0].instanceId,
    panel: student.reference({ name: "Ada Lovelace" }),
  });
  assert.equal(openedChild.status, "opened");
  const childId = openedChild.instanceId;
  const openedSnapshot = engine.getSnapshot();

  assert.notEqual(childId, initialSnapshot.activePanelId);
  assert.notEqual(openedSnapshot, initialSnapshot);
  assert.equal(openedSnapshot.panels.length, 2);
  assert.deepEqual(openedSnapshot.panels[1], {
    instanceId: childId,
    instanceRef: openedSnapshot.panels[1].instanceRef,
    kind: "student",
    title: "Ada Lovelace",
    isRoot: false,
    closable: true,
    reference: student.reference({ name: "Ada Lovelace" }),
  });
  assert.equal(openedSnapshot.activePanelId, childId);
  assert.ok(Object.isFrozen(openedSnapshot));
  assert.ok(Object.isFrozen(openedSnapshot.panels));
  assert.equal(notifications.length, 1);

  assert.deepEqual(
    engine.close({
      target: targetFor(engine, childId),
    }),
    {
      status: "closed",
      panelId: childId,
      removedPanelIds: [childId],
      activePanelId: initialSnapshot.panels[0].instanceId,
      navigationIntent: "push",
    },
  );
  const closedSnapshot = engine.getSnapshot();
  assert.equal(closedSnapshot.panels.length, 1);
  assert.equal(
    closedSnapshot.panels[0].instanceId,
    initialSnapshot.panels[0].instanceId,
  );
  assert.equal(
    closedSnapshot.activePanelId,
    initialSnapshot.panels[0].instanceId,
  );
  assert.equal(notifications.length, 2);

  assert.deepEqual(
    engine.close({
      target: targetFor(engine, initialSnapshot.panels[0].instanceId),
    }),
    {
      status: "rejected",
      command: "close",
      reason: "root-panel",
      panelId: initialSnapshot.panels[0].instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), closedSnapshot);
  assert.equal(notifications.length, 2);

  unsubscribe();
  engine.open({
    originId: initialSnapshot.panels[0].instanceId,
    panel: student.reference({ name: "Grace Hopper" }),
  });
  assert.equal(notifications.length, 2);
});

test("reuse navigates to a matching semantic Panel and removes its dependent suffix", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    deduplication: "reuse",
    key: ({ classId }) => classId,
    title: ({ name }) => name,
  });
  const learner = definePanel({
    kind: "learner",
    deduplication: "allow-many",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel, learner] });
  const rootId = engine.getSnapshot().activePanelId;

  const openedClass = engine.open({
    originId: rootId,
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  assert.equal(openedClass.status, "opened");
  const classId = openedClass.instanceId;
  const openedLearner = engine.open({
    originId: classId,
    panel: learner.reference({ learnerId: "learner-a", name: "Ada" }),
  });
  assert.equal(openedLearner.status, "opened");

  const reusedClass = engine.open({
    originId: rootId,
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  const snapshot = engine.getSnapshot();

  assert.deepEqual(reusedClass, {
    status: "reused",
    instanceId: classId,
    removedPanelIds: [openedLearner.instanceId],
  });
  assert.equal(snapshot.panels.length, 2);
  assert.equal(snapshot.activePanelId, classId);
  assert.equal(snapshot.deepestPanelId, classId);
  assert.deepEqual(snapshot.visiblePanelIds, [rootId, classId]);
  assert.equal(snapshot.panels[1].panelKey, "class-a");
});

test("replace creates a fresh instance for a matching semantic Panel", () => {
  const root = defineRootPanel({ kind: "tools", title: "Tools" });
  const uploader = definePanel({
    kind: "uploader",
    deduplication: "replace",
    key: ({ slot }) => slot,
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [uploader] });
  const rootId = engine.getSnapshot().activePanelId;
  const first = engine.open({
    originId: rootId,
    panel: uploader.reference({ slot: "primary", name: "First upload" }),
  });
  assert.equal(first.status, "opened");

  const replacement = engine.open({
    originId: rootId,
    panel: uploader.reference({ slot: "primary", name: "Fresh upload" }),
  });

  assert.equal(replacement.status, "replaced");
  assert.equal(replacement.replacedInstanceId, first.instanceId);
  assert.notEqual(replacement.instanceId, first.instanceId);
  assert.deepEqual(replacement.removedPanelIds, [first.instanceId]);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ title }) => title),
    ["Tools", "Fresh upload"],
  );
});

test("allow-many permits matching semantic Panels with distinct Instance IDs", () => {
  const root = defineRootPanel({ kind: "drafts", title: "Drafts" });
  const draft = definePanel({
    kind: "draft",
    deduplication: "allow-many",
    key: ({ template }) => template,
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [draft] });
  const first = engine.open({
    panel: draft.reference({ template: "blank", name: "First draft" }),
  });
  assert.equal(first.status, "opened");
  const second = engine.open({
    originId: first.instanceId,
    panel: draft.reference({ template: "blank", name: "Second draft" }),
  });

  assert.equal(second.status, "opened");
  assert.notEqual(second.instanceId, first.instanceId);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ panelKey }) => panelKey),
    [undefined, "blank", "blank"],
  );
});

test("stale and invalid Origins return typed rejections without publishing", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    deduplication: "reuse",
    key: ({ classId }) => classId,
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel] });
  const rootId = engine.getSnapshot().activePanelId;
  const first = engine.open({
    originId: rootId,
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  assert.equal(first.status, "opened");
  const second = engine.open({
    originId: rootId,
    panel: classPanel.reference({ classId: "class-b", name: "Class B" }),
  });
  assert.equal(second.status, "opened");
  const beforeRejections = engine.getSnapshot();

  assert.deepEqual(
    engine.open({
      originId: first.instanceId,
      panel: classPanel.reference({ classId: "class-c", name: "Class C" }),
    }),
    {
      status: "rejected",
      reason: "stale-origin",
      originId: first.instanceId,
    },
  );
  assert.deepEqual(
    engine.open({
      originId: "foreign-panel-id",
      panel: classPanel.reference({ classId: "class-c", name: "Class C" }),
    }),
    {
      status: "rejected",
      reason: "invalid-origin",
      originId: "foreign-panel-id",
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejections);
});

test("Panel Instance IDs are numbered within their own engine, and Refs are what tell engines apart", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
  });
  const firstEngine = createPanelEngine({ root, panels: [classPanel] });
  const secondEngine = createPanelEngine({ root, panels: [classPanel] });
  const firstRootId = firstEngine.getSnapshot().activePanelId;
  const secondRootId = secondEngine.getSnapshot().activePanelId;

  // Deliberate, and the whole point: an identity that counted engines could
  // never survive a server render, because a server process creates one engine
  // per request and a browser creates its first.
  assert.equal(firstRootId, secondRootId);

  // What it costs. A bare Panel Instance ID names a position in whichever
  // engine is asked, so one engine's id passed to another is not refused — it
  // means that engine's own Panel. Everything that can take a Panel Instance
  // Ref takes one, and a Ref still cannot cross.
  const openedWithForeignId = secondEngine.open({
    originId: firstRootId,
    panel: classPanel.reference({ name: "Class A" }),
  });
  assert.equal(openedWithForeignId.status, "opened");
  assert.equal(firstEngine.getSnapshot().panels.length, 1);
  assert.deepEqual(
    firstEngine.close({
      target: secondEngine.getSnapshot().panels[1].instanceRef,
    }),
    {
      status: "rejected",
      command: "close",
      reason: "foreign-workspace",
      panelId: openedWithForeignId.instanceId,
    },
  );

  // An id that names nothing at all is still refused. Spelled as something no
  // Engine would ever mint, because the format is not part of the Contract.
  assert.deepEqual(
    secondEngine.open({
      originId: "no-such-panel",
      panel: classPanel.reference({ name: "Class B" }),
    }),
    {
      status: "rejected",
      reason: "invalid-origin",
      originId: "no-such-panel",
    },
  );
});

test("an engine rejects references from unregistered Panel definitions", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const registeredClass = definePanel({
    kind: "class",
    deduplication: "reuse",
    key: ({ classId }) => classId,
    title: ({ name }) => name,
  });
  const foreignClass = definePanel({
    kind: "class",
    deduplication: "allow-many",
    title: ({ name }) => name,
  });
  const foreignReport = definePanel({
    kind: "report",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [registeredClass] });
  const beforeRejection = engine.getSnapshot();

  assert.deepEqual(
    engine.open({ panel: foreignClass.reference({ name: "Class A" }) }),
    {
      status: "rejected",
      reason: "invalid-panel-reference",
      originId: beforeRejection.activePanelId,
      panelKind: "class",
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejection);
  assert.deepEqual(
    engine.open({ panel: foreignReport.reference({ name: "Report A" }) }),
    {
      status: "rejected",
      reason: "invalid-panel-reference",
      originId: beforeRejection.activePanelId,
      panelKind: "report",
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejection);
});

test("reuse preserves an Origin below the match and distinguishes Active from Deepest", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    deduplication: "reuse",
    key: ({ classId }) => classId,
    title: ({ name }) => name,
  });
  const learner = definePanel({
    kind: "learner",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel, learner] });
  const openedClass = engine.open({
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  assert.equal(openedClass.status, "opened");
  const openedLearner = engine.open({
    originId: openedClass.instanceId,
    panel: learner.reference({ name: "Ada Lovelace" }),
  });
  assert.equal(openedLearner.status, "opened");

  const reusedClass = engine.open({
    originId: openedLearner.instanceId,
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  const snapshot = engine.getSnapshot();

  assert.deepEqual(reusedClass, {
    status: "reused",
    instanceId: openedClass.instanceId,
    removedPanelIds: [],
  });
  assert.equal(snapshot.panels.length, 3);
  assert.equal(snapshot.activePanelId, openedClass.instanceId);
  assert.equal(snapshot.deepestPanelId, openedLearner.instanceId);
  assert.deepEqual(snapshot.visiblePanelIds, [
    snapshot.panels[0].instanceId,
    openedClass.instanceId,
    openedLearner.instanceId,
  ]);
});

test("replace rejects a matching semantic identity at or before its Origin", () => {
  const root = defineRootPanel({ kind: "tools", title: "Tools" });
  const uploader = definePanel({
    kind: "uploader",
    deduplication: "replace",
    key: ({ slot }) => slot,
    title: ({ name }) => name,
  });
  const details = definePanel({
    kind: "details",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [uploader, details] });
  const openedUploader = engine.open({
    panel: uploader.reference({ slot: "primary", name: "Uploader" }),
  });
  assert.equal(openedUploader.status, "opened");
  const openedDetails = engine.open({
    originId: openedUploader.instanceId,
    panel: details.reference({ name: "Upload details" }),
  });
  assert.equal(openedDetails.status, "opened");
  const beforeRejection = engine.getSnapshot();

  assert.deepEqual(
    engine.open({
      originId: openedDetails.instanceId,
      panel: uploader.reference({ slot: "primary", name: "Fresh uploader" }),
    }),
    {
      status: "rejected",
      reason: "deduplication-conflict",
      originId: openedDetails.instanceId,
      panelKind: "uploader",
      panelKey: "primary",
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejection);
});

test("a Panel update policy validates typed updates and commits complete descriptors atomically", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
    update: {
      validate: (update) =>
        typeof update === "object" &&
        update !== null &&
        "type" in update &&
        (update.type === "rename" || update.type === "noop") &&
        (update.type !== "rename" ||
          ("name" in update && typeof update.name === "string")),
      validateResult: (value) =>
        typeof value === "object" &&
        value !== null &&
        "classId" in value &&
        typeof value.classId === "string" &&
        "name" in value &&
        typeof value.name === "string",
      apply: (current, update) =>
        update.type === "noop" ? current : { ...current, name: update.name },
      navigation: "replace",
    },
  });
  const engine = createPanelEngine({ root, panels: [classPanel] });
  const opened = engine.open({
    panel: classPanel.reference({ classId: "class-a", name: "Class A" }),
  });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") throw new Error("Expected opened Class");

  assert.deepEqual(
    engine.update({
      definition: classPanel,
      target: targetFor(engine, opened.instanceId),
      update: { type: "rename", name: "Class Alpha" },
    }),
    {
      status: "updated",
      panelId: opened.instanceId,
      navigationIntent: "replace",
    },
  );
  const updatedSnapshot = engine.getSnapshot();
  assert.equal(updatedSnapshot.version, 2);
  assert.equal(updatedSnapshot.panels[1].title, "Class Alpha");
  assert.deepEqual(updatedSnapshot.panels[1].reference.input, {
    classId: "class-a",
    name: "Class Alpha",
  });
  assert.equal(updatedSnapshot.panels[1].instanceId, opened.instanceId);

  assert.deepEqual(
    engine.update({
      definition: classPanel,
      target: targetFor(engine, opened.instanceId),
      update: { type: "noop" },
    }),
    {
      status: "unchanged",
      command: "update",
      panelId: opened.instanceId,
      navigationIntent: "none",
    },
  );
  assert.equal(engine.getSnapshot(), updatedSnapshot);

  assert.deepEqual(
    engine.update({
      definition: classPanel,
      target: targetFor(engine, opened.instanceId),
      update: { name: "arbitrary shallow merge" },
    }),
    {
      status: "rejected",
      command: "update",
      reason: "invalid-update",
      panelId: opened.instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), updatedSnapshot);

  const foreignClassPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
  });
  assert.deepEqual(
    engine.update({
      definition: foreignClassPanel,
      target: targetFor(engine, opened.instanceId),
      update: { type: "noop" },
    }),
    {
      status: "rejected",
      command: "update",
      reason: "invalid-panel-reference",
      panelId: opened.instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), updatedSnapshot);
});

test("Panel definitions capture immutable update policies at registration", () => {
  const policy = {
    validate: (update) => update?.type === "rename",
    validateResult: (value) => typeof value?.name === "string",
    apply: (current, update) => ({ ...current, name: update.name }),
    navigation: "replace",
  };
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const record = definePanel({
    kind: "record",
    title: ({ name }) => name,
    update: policy,
  });
  assert.ok(Object.isFrozen(record.update));
  assert.notEqual(record.update, policy);
  policy.apply = () => ({ name: "Mutated policy" });

  const engine = createPanelEngine({ root, panels: [record] });
  const opened = engine.open({ panel: record.reference({ name: "Original" }) });
  if (opened.status !== "opened") throw new Error("Expected opened Record");
  assert.deepEqual(
    engine.update({
      definition: record,
      target: targetFor(engine, opened.instanceId),
      update: { type: "rename", name: "Updated" },
    }),
    {
      status: "updated",
      panelId: opened.instanceId,
      navigationIntent: "replace",
    },
  );
  assert.equal(engine.getSnapshot().panels[1].title, "Updated");
});

test("activate changes Active without collapsing Deepest and reports no-op activation", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
  });
  const learner = definePanel({
    kind: "learner",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel, learner] });
  const openedClass = engine.open({
    panel: classPanel.reference({ name: "Class A" }),
  });
  const openedLearner = engine.open({
    panel: learner.reference({ name: "Learner A" }),
  });
  assert.equal(openedClass.status, "opened");
  assert.equal(openedLearner.status, "opened");
  if (openedClass.status !== "opened" || openedLearner.status !== "opened") {
    throw new Error("Expected open outcomes");
  }

  assert.deepEqual(
    engine.activate({
      target: targetFor(engine, openedClass.instanceId),
    }),
    {
      status: "activated",
      panelId: openedClass.instanceId,
      navigationIntent: "replace",
    },
  );
  const activated = engine.getSnapshot();
  assert.equal(activated.version, 3);
  assert.equal(activated.activePanelId, openedClass.instanceId);
  assert.equal(activated.deepestPanelId, openedLearner.instanceId);

  assert.deepEqual(
    engine.activate({
      target: targetFor(engine, openedClass.instanceId),
    }),
    {
      status: "unchanged",
      command: "activate",
      panelId: openedClass.instanceId,
      navigationIntent: "none",
    },
  );
  assert.equal(engine.getSnapshot(), activated);
});

test("collapse retains its target, removes descendants, and rejects stale targets atomically", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
  });
  const learner = definePanel({
    kind: "learner",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel, learner] });
  const openedClass = engine.open({
    panel: classPanel.reference({ name: "Class A" }),
  });
  const openedLearner = engine.open({
    panel: learner.reference({ name: "Learner A" }),
  });
  if (openedClass.status !== "opened" || openedLearner.status !== "opened") {
    throw new Error("Expected open outcomes");
  }

  const beforeNoop = engine.getSnapshot();
  const learnerTarget = targetFor(engine, openedLearner.instanceId);
  assert.deepEqual(
    engine.collapse({
      target: learnerTarget,
    }),
    {
      status: "unchanged",
      command: "collapse",
      panelId: openedLearner.instanceId,
      navigationIntent: "none",
    },
  );
  assert.equal(engine.getSnapshot(), beforeNoop);

  assert.deepEqual(
    engine.collapse({
      target: targetFor(engine, openedClass.instanceId),
    }),
    {
      status: "collapsed",
      panelId: openedClass.instanceId,
      removedPanelIds: [openedLearner.instanceId],
      navigationIntent: "push",
    },
  );
  const collapsed = engine.getSnapshot();
  assert.equal(collapsed.version, 3);
  assert.equal(collapsed.activePanelId, openedClass.instanceId);
  assert.equal(collapsed.deepestPanelId, openedClass.instanceId);

  assert.deepEqual(
    engine.collapse({
      target: learnerTarget,
    }),
    {
      status: "rejected",
      command: "collapse",
      reason: "stale-panel",
      panelId: openedLearner.instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), collapsed);
});

test("close removes a dependent suffix while enforcing Root and definition closability", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const pinned = definePanel({
    kind: "pinned",
    closable: false,
    title: ({ name }) => name,
  });
  const details = definePanel({
    kind: "details",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [pinned, details] });
  const openedPinned = engine.open({
    panel: pinned.reference({ name: "Pinned" }),
  });
  const openedDetails = engine.open({
    panel: details.reference({ name: "Details" }),
  });
  if (openedPinned.status !== "opened" || openedDetails.status !== "opened") {
    throw new Error("Expected open outcomes");
  }
  const beforeRejections = engine.getSnapshot();

  assert.deepEqual(
    engine.close({
      target: beforeRejections.panels[0].instanceRef,
    }),
    {
      status: "rejected",
      command: "close",
      reason: "root-panel",
      panelId: beforeRejections.panels[0].instanceId,
    },
  );
  assert.deepEqual(
    engine.close({
      target: targetFor(engine, openedPinned.instanceId),
    }),
    {
      status: "rejected",
      command: "close",
      reason: "not-closable",
      panelId: openedPinned.instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejections);

  assert.deepEqual(engine.close(), {
    status: "closed",
    panelId: openedDetails.instanceId,
    removedPanelIds: [openedDetails.instanceId],
    activePanelId: openedPinned.instanceId,
    navigationIntent: "push",
  });
  assert.equal(engine.getSnapshot().version, 3);
  assert.equal(engine.getSnapshot().deepestPanelId, openedPinned.instanceId);
});

test("update failures reject without publishing partially validated descriptors", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({
    kind: "editor",
    deduplication: "reuse",
    key: ({ id }) => id,
    title: ({ name }) => {
      if (name === "invalid") throw new Error("invalid title input");
      return name;
    },
    update: {
      validate: (update) => {
        if (update?.type === "validator-failure") {
          throw new Error("validator failure");
        }
        return typeof update?.type === "string";
      },
      validateResult: (value) =>
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "string" &&
        "name" in value &&
        typeof value.name === "string",
      apply: (current, update) =>
        update.type === "change-identity"
          ? { ...current, id: "changed" }
          : { ...current, name: update.name },
      navigation: "none",
    },
  });
  const engine = createPanelEngine({ root, panels: [editor] });
  const opened = engine.open({
    panel: editor.reference({ id: "editor-a", name: "Editor A" }),
  });
  if (opened.status !== "opened") throw new Error("Expected opened Editor");
  const beforeFailures = engine.getSnapshot();

  for (const [update, reason] of [
    [{ type: "validator-failure" }, "invalid-update"],
    [{ type: "rename", name: "invalid" }, "invalid-update"],
    [{ type: "invalid-result" }, "invalid-update"],
    [{ type: "change-identity" }, "identity-change"],
  ]) {
    assert.deepEqual(
      engine.update({
        definition: editor,
        target: targetFor(engine, opened.instanceId),
        update,
      }),
      {
        status: "rejected",
        command: "update",
        reason,
        panelId: opened.instanceId,
      },
    );
    assert.equal(engine.getSnapshot(), beforeFailures);
  }
});

test("versioned commands isolate Workspaces and cannot remove non-closable descendants", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const branch = definePanel({
    kind: "branch",
    deduplication: "reuse",
    key: ({ id }) => id,
    title: ({ name }) => name,
  });
  const pinned = definePanel({
    kind: "pinned",
    closable: false,
    title: ({ name }) => name,
  });
  const leaf = definePanel({
    kind: "leaf",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [branch, pinned, leaf] });
  const openedBranch = engine.open({
    panel: branch.reference({ id: "branch-a", name: "Branch A" }),
  });
  const openedPinned = engine.open({
    panel: pinned.reference({ name: "Pinned" }),
  });
  const openedLeaf = engine.open({ panel: leaf.reference({ name: "Leaf" }) });
  if (
    openedBranch.status !== "opened" ||
    openedPinned.status !== "opened" ||
    openedLeaf.status !== "opened"
  ) {
    throw new Error("Expected branch fixture to open");
  }
  const branchTarget = targetFor(engine, openedBranch.instanceId);
  const pinnedTarget = targetFor(engine, openedPinned.instanceId);
  const beforeRejections = engine.getSnapshot();
  let rejectionNotifications = 0;
  const unsubscribe = engine.subscribe(() => rejectionNotifications++);

  const forgedTarget = Object.freeze({ ...branchTarget });
  assert.deepEqual(engine.activate({ target: forgedTarget }), {
    status: "rejected",
    command: "activate",
    reason: "invalid-panel-reference",
    panelId: openedBranch.instanceId,
  });
  assert.deepEqual(
    engine.update({
      definition: branch,
      target: forgedTarget,
      update: {},
    }),
    {
      status: "rejected",
      command: "update",
      reason: "invalid-panel-reference",
      panelId: openedBranch.instanceId,
    },
  );
  assert.deepEqual(engine.collapse({ target: forgedTarget }), {
    status: "rejected",
    command: "collapse",
    reason: "invalid-panel-reference",
    panelId: openedBranch.instanceId,
  });
  assert.deepEqual(engine.close({ target: forgedTarget }), {
    status: "rejected",
    command: "close",
    reason: "invalid-panel-reference",
    panelId: openedBranch.instanceId,
  });
  assert.deepEqual(
    engine.activate({
      target: { ...branchTarget, kind: "forged-kind" },
    }),
    {
      status: "rejected",
      command: "activate",
      reason: "invalid-panel-reference",
      panelId: openedBranch.instanceId,
    },
  );
  assert.deepEqual(
    engine.close({
      target: branchTarget,
    }),
    {
      status: "rejected",
      command: "close",
      reason: "not-closable",
      panelId: openedPinned.instanceId,
    },
  );
  assert.deepEqual(
    engine.collapse({
      target: branchTarget,
    }),
    {
      status: "rejected",
      command: "collapse",
      reason: "not-closable",
      panelId: openedPinned.instanceId,
    },
  );
  assert.deepEqual(
    engine.open({
      originId: openedBranch.instanceId,
      panel: leaf.reference({ name: "Replacement" }),
    }),
    {
      status: "rejected",
      reason: "not-closable",
      originId: openedBranch.instanceId,
      panelId: openedPinned.instanceId,
    },
  );
  assert.deepEqual(
    engine.open({
      originId: beforeRejections.panels[0].instanceId,
      panel: branch.reference({ id: "branch-a", name: "Branch A" }),
    }),
    {
      status: "rejected",
      reason: "not-closable",
      originId: beforeRejections.panels[0].instanceId,
      panelId: openedPinned.instanceId,
    },
  );
  assert.equal(engine.getSnapshot(), beforeRejections);
  assert.equal(rejectionNotifications, 0);
  unsubscribe();

  const foreign = createPanelEngine({ root, panels: [branch, pinned, leaf] });
  assert.deepEqual(
    foreign.close({
      target: pinnedTarget,
    }),
    {
      status: "rejected",
      command: "close",
      reason: "foreign-workspace",
      panelId: openedPinned.instanceId,
    },
  );
  assert.equal(foreign.getSnapshot().version, 0);
});

test("a dirty Panel stages close confirmation and Stay preserves its work", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({
    kind: "editor",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [editor] });
  const opened = engine.open({
    panel: editor.reference({ name: "Draft article" }),
  });
  if (opened.status !== "opened") throw new Error("Expected editor to open");
  const target = targetFor(engine, opened.instanceId);
  const guardCalls = [];
  engine.registerLifecycle({
    target,
    lifecycle: {
      guard: (transition) => {
        guardCalls.push(transition);
        return {
          status: "confirm",
          message: "Save changes before closing?",
        };
      },
      save: async () => {},
      discard: async () => {},
    },
  });
  const beforeClose = engine.getSnapshot();

  assert.deepEqual(engine.close({ target }), {
    status: "confirmation-required",
    command: "close",
    panelIds: [opened.instanceId],
  });
  const awaitingDecision = engine.getSnapshot();
  assert.equal(awaitingDecision.version, beforeClose.version);
  assert.equal(awaitingDecision.panels, beforeClose.panels);
  assert.deepEqual(awaitingDecision.transition, {
    command: "close",
    panels: [
      {
        panelId: opened.instanceId,
        panelTitle: "Draft article",
        message: "Save changes before closing?",
      },
    ],
  });
  assert.deepEqual(guardCalls, [
    {
      command: "close",
      removedPanelIds: [opened.instanceId],
    },
  ]);

  assert.deepEqual(await engine.resolveTransition({ decision: "stay" }), {
    status: "stayed",
    command: "close",
    panelIds: [opened.instanceId],
  });
  const stayed = engine.getSnapshot();
  assert.equal(stayed.version, beforeClose.version);
  assert.equal(stayed.panels, beforeClose.panels);
  assert.equal(stayed.transition, null);
});

test("Save and Discard each run their lifecycle operation and commit close once", async () => {
  for (const decision of ["save", "discard"]) {
    const root = defineRootPanel({ kind: "root", title: "Root" });
    const editor = definePanel({
      kind: "editor",
      title: ({ name }) => name,
    });
    const engine = createPanelEngine({ root, panels: [editor] });
    const opened = engine.open({
      panel: editor.reference({ name: `${decision} draft` }),
    });
    if (opened.status !== "opened") throw new Error("Expected editor to open");
    const target = targetFor(engine, opened.instanceId);
    const operations = [];
    engine.registerLifecycle({
      target,
      lifecycle: {
        guard: () => ({ status: "confirm", message: "Unsaved changes" }),
        save: async () => operations.push("save"),
        discard: async () => operations.push("discard"),
      },
    });
    const beforeClose = engine.getSnapshot();
    engine.close({ target });

    const resolution = await engine.resolveTransition({ decision });
    assert.equal(resolution.status, "committed");
    assert.equal(resolution.decision, decision);
    assert.equal(resolution.command, "close");
    assert.deepEqual(resolution.panelIds, [opened.instanceId]);
    assert.equal(resolution.outcome.status, "closed");
    assert.equal(operations.length, 1);
    assert.equal(operations[0], decision);
    assert.equal(engine.getSnapshot().panels.length, 1);
    assert.equal(engine.getSnapshot().version, beforeClose.version + 1);
    assert.equal(engine.getSnapshot().transition, null);
    assert.deepEqual(await engine.resolveTransition({ decision }), {
      status: "rejected",
      reason: "no-pending-transition",
    });
  }
});

test("multiple dirty Panels are confirmed and saved deepest-first before one atomic close", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor] });
  const parent = engine.open({
    panel: editor.reference({ name: "Parent draft" }),
  });
  if (parent.status !== "opened") throw new Error("Expected parent editor");
  const child = engine.open({
    originId: parent.instanceId,
    panel: editor.reference({ name: "Child draft" }),
  });
  if (child.status !== "opened") throw new Error("Expected child editor");
  const calls = [];

  for (const [opened, title] of [
    [parent, "Parent draft"],
    [child, "Child draft"],
  ]) {
    engine.registerLifecycle({
      target: targetFor(engine, opened.instanceId),
      lifecycle: {
        dirty: true,
        guard: () => {
          calls.push(`guard:${title}`);
          return { status: "confirm", message: `Save ${title}?` };
        },
        save: async () => calls.push(`save:${title}`),
        discard: async () => calls.push(`discard:${title}`),
      },
    });
  }
  const before = engine.getSnapshot();

  assert.deepEqual(
    engine.close({ target: targetFor(engine, parent.instanceId) }),
    {
      status: "confirmation-required",
      command: "close",
      panelIds: [child.instanceId, parent.instanceId],
    },
  );
  assert.deepEqual(calls, ["guard:Child draft", "guard:Parent draft"]);
  assert.deepEqual(engine.getSnapshot().transition, {
    command: "close",
    panels: [
      {
        panelId: child.instanceId,
        panelTitle: "Child draft",
        message: "Save Child draft?",
      },
      {
        panelId: parent.instanceId,
        panelTitle: "Parent draft",
        message: "Save Parent draft?",
      },
    ],
  });
  assert.equal(engine.getSnapshot().version, before.version);
  assert.equal(engine.getSnapshot().panels, before.panels);

  const resolution = await engine.resolveTransition({ decision: "save" });
  assert.equal(resolution.status, "committed");
  assert.deepEqual(resolution.panelIds, [child.instanceId, parent.instanceId]);
  assert.deepEqual(calls, [
    "guard:Child draft",
    "guard:Parent draft",
    "save:Child draft",
    "save:Parent draft",
  ]);
  assert.equal(engine.getSnapshot().panels.length, 1);
  assert.equal(engine.getSnapshot().version, before.version + 1);
});

test("a failed aggregate save keeps the stack pending and retries only unfinished work with one AbortSignal", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor] });
  const parent = engine.open({ panel: editor.reference({ name: "Parent" }) });
  if (parent.status !== "opened") throw new Error("Expected parent");
  const child = engine.open({
    originId: parent.instanceId,
    panel: editor.reference({ name: "Child" }),
  });
  if (child.status !== "opened") throw new Error("Expected child");
  const calls = [];
  const signals = [];
  let parentAttempts = 0;

  engine.registerLifecycle({
    target: targetFor(engine, parent.instanceId),
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Parent?" }),
      save: async ({ signal }) => {
        signals.push(signal);
        calls.push("save:Parent");
        parentAttempts += 1;
        if (parentAttempts === 1) throw new Error("Parent save failed");
      },
      discard: async () => {},
    },
  });
  engine.registerLifecycle({
    target: targetFor(engine, child.instanceId),
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Child?" }),
      save: async ({ signal }) => {
        signals.push(signal);
        calls.push("save:Child");
      },
      discard: async () => {},
    },
  });
  const before = engine.getSnapshot();
  engine.close({ target: targetFor(engine, parent.instanceId) });

  await assert.rejects(
    engine.resolveTransition({ decision: "save" }),
    /Parent save failed/,
  );
  assert.deepEqual(calls, ["save:Child", "save:Parent"]);
  assert.equal(engine.getSnapshot().panels, before.panels);
  assert.equal(engine.getSnapshot().version, before.version);
  assert.ok(engine.getSnapshot().transition);
  assert.equal(signals[0], signals[1]);
  assert.equal(signals[0].aborted, false);

  const resolution = await engine.resolveTransition({ decision: "save" });
  assert.equal(resolution.status, "committed");
  assert.deepEqual(calls, ["save:Child", "save:Parent", "save:Parent"]);
  assert.equal(signals[0], signals[2]);
  assert.equal(engine.getSnapshot().panels.length, 1);
});

test("identical destructive commands coalesce while different commands reject during confirmation", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const report = definePanel({ kind: "report", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor, report] });
  const opened = engine.open({ panel: editor.reference({ name: "Draft" }) });
  if (opened.status !== "opened") throw new Error("Expected editor");
  const target = targetFor(engine, opened.instanceId);
  let guardCalls = 0;
  let notifications = 0;
  engine.registerLifecycle({
    target,
    lifecycle: {
      dirty: true,
      guard: () => {
        guardCalls += 1;
        return { status: "confirm", message: "Save Draft?" };
      },
      save: async () => {},
      discard: async () => {},
    },
  });
  engine.subscribe(() => notifications++);

  const staged = engine.close({ target });
  assert.deepEqual(engine.close({ target }), staged);
  assert.equal(guardCalls, 1);
  assert.equal(notifications, 1);
  assert.deepEqual(engine.close({ target: { ...target, kind: "forged" } }), {
    status: "rejected",
    command: "close",
    reason: "invalid-panel-reference",
    panelId: target.instanceId,
  });
  const rootTarget = engine.getSnapshot().panels[0].instanceRef;
  assert.deepEqual(engine.collapse({ target: rootTarget }), {
    status: "rejected",
    command: "collapse",
    reason: "transition-in-progress",
    panelId: rootTarget.instanceId,
  });
  assert.deepEqual(
    engine.open({
      originId: engine.getSnapshot().panels[0].instanceId,
      panel: report.reference({ name: "Report" }),
    }),
    {
      status: "rejected",
      reason: "transition-in-progress",
      originId: engine.getSnapshot().panels[0].instanceId,
    },
  );
  assert.equal(guardCalls, 1);
  assert.equal(notifications, 1);
});

test("a stack version change cancels a stale pending transition before lifecycle work", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor] });
  const opened = engine.open({ panel: editor.reference({ name: "Draft" }) });
  if (opened.status !== "opened") throw new Error("Expected editor");
  const target = targetFor(engine, opened.instanceId);
  let saves = 0;
  engine.registerLifecycle({
    target,
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Draft?" }),
      save: async () => {
        saves += 1;
      },
      discard: async () => {},
    },
  });
  engine.close({ target });
  const stagedVersion = engine.getSnapshot().version;

  assert.equal(
    engine.activate({ target: engine.getSnapshot().panels[0].instanceRef })
      .status,
    "activated",
  );
  assert.equal(engine.getSnapshot().version, stagedVersion + 1);
  assert.ok(engine.getSnapshot().transition);
  assert.deepEqual(await engine.resolveTransition({ decision: "save" }), {
    status: "cancelled",
    command: "close",
    reason: "stale-transition",
    panelIds: [opened.instanceId],
  });
  assert.equal(saves, 0);
  assert.equal(engine.getSnapshot().panels.length, 2);
  assert.equal(engine.getSnapshot().transition, null);
});

test("an asynchronous resolution keeps the transition lock until it settles", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const report = definePanel({ kind: "report", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor, report] });
  const opened = engine.open({ panel: editor.reference({ name: "Draft" }) });
  if (opened.status !== "opened") throw new Error("Expected editor");
  const target = targetFor(engine, opened.instanceId);
  let releaseSave;
  const saveGate = new Promise((resolve) => {
    releaseSave = resolve;
  });
  engine.registerLifecycle({
    target,
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Draft?" }),
      save: async () => saveGate,
      discard: async () => {
        throw new Error("Discard must not race Save");
      },
    },
  });
  engine.close({ target });
  const resolving = engine.resolveTransition({ decision: "save" });

  assert.deepEqual(await engine.resolveTransition({ decision: "discard" }), {
    status: "rejected",
    reason: "transition-in-progress",
  });
  assert.deepEqual(
    engine.open({
      originId: engine.getSnapshot().panels[0].instanceId,
      panel: report.reference({ name: "Report" }),
    }),
    {
      status: "rejected",
      reason: "transition-in-progress",
      originId: engine.getSnapshot().panels[0].instanceId,
    },
  );
  releaseSave();
  assert.equal((await resolving).status, "committed");
  assert.equal(engine.getSnapshot().panels.length, 1);
});

test("a version change aborts in-flight lifecycle work and skips the remaining aggregate", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor] });
  const parent = engine.open({ panel: editor.reference({ name: "Parent" }) });
  if (parent.status !== "opened") throw new Error("Expected parent");
  const child = engine.open({
    originId: parent.instanceId,
    panel: editor.reference({ name: "Child" }),
  });
  if (child.status !== "opened") throw new Error("Expected child");
  const calls = [];
  let operationSignal;
  let releaseChild;
  const childGate = new Promise((resolve) => {
    releaseChild = resolve;
  });
  engine.registerLifecycle({
    target: targetFor(engine, parent.instanceId),
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Parent?" }),
      save: async () => calls.push("save:Parent"),
      discard: async () => {},
    },
  });
  engine.registerLifecycle({
    target: targetFor(engine, child.instanceId),
    lifecycle: {
      dirty: true,
      guard: () => ({ status: "confirm", message: "Save Child?" }),
      save: async ({ signal }) => {
        operationSignal = signal;
        calls.push("save:Child");
        await childGate;
      },
      discard: async () => {},
    },
  });
  engine.close({ target: targetFor(engine, parent.instanceId) });
  const resolving = engine.resolveTransition({ decision: "save" });
  await Promise.resolve();

  engine.activate({ target: engine.getSnapshot().panels[0].instanceRef });
  const abortedDuringOperation = operationSignal.aborted;
  releaseChild();
  const resolution = await resolving;

  assert.equal(abortedDuringOperation, true);
  assert.equal(resolution.status, "cancelled");
  assert.deepEqual(calls, ["save:Child"]);
  assert.equal(engine.getSnapshot().panels.length, 3);
});

test("Branch Replacement confirms before removing a dirty Panel", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({
    kind: "editor",
    title: ({ name }) => name,
  });
  const report = definePanel({
    kind: "report",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [editor, report] });
  const openedEditor = engine.open({
    panel: editor.reference({ name: "Dirty draft" }),
  });
  if (openedEditor.status !== "opened") throw new Error("Expected editor");
  const guardCalls = [];
  engine.registerLifecycle({
    target: targetFor(engine, openedEditor.instanceId),
    lifecycle: {
      guard: (proposal) => {
        guardCalls.push(proposal);
        return { status: "confirm", message: "Replace dirty draft?" };
      },
      save: async () => {},
      discard: async () => {},
    },
  });
  const beforeReplacement = engine.getSnapshot();

  assert.deepEqual(
    engine.open({
      originId: beforeReplacement.panels[0].instanceId,
      panel: report.reference({ name: "Attendance report" }),
    }),
    {
      status: "confirmation-required",
      command: "open",
      panelIds: [openedEditor.instanceId],
    },
  );
  assert.equal(engine.getSnapshot().version, beforeReplacement.version);
  assert.equal(engine.getSnapshot().panels, beforeReplacement.panels);
  assert.deepEqual(guardCalls, [
    { command: "open", removedPanelIds: [openedEditor.instanceId] },
  ]);

  const resolution = await engine.resolveTransition({ decision: "discard" });
  assert.equal(resolution.status, "committed");
  assert.equal(resolution.decision, "discard");
  assert.equal(resolution.command, "open");
  assert.deepEqual(resolution.panelIds, [openedEditor.instanceId]);
  assert.equal(resolution.outcome.status, "opened");
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ title }) => title),
    ["Root", "Attendance report"],
  );
  assert.equal(engine.getSnapshot().version, beforeReplacement.version + 1);
});

test("Branch Replacement evaluates every dirty Panel deepest-first and aggregates confirmations", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const report = definePanel({ kind: "report", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor, report] });
  const parent = engine.open({ panel: editor.reference({ name: "Parent" }) });
  if (parent.status !== "opened") throw new Error("Expected parent");
  const child = engine.open({
    originId: parent.instanceId,
    panel: editor.reference({ name: "Child" }),
  });
  if (child.status !== "opened") throw new Error("Expected child");
  const calls = [];
  const parentTarget = targetFor(engine, parent.instanceId);
  const childTarget = targetFor(engine, child.instanceId);
  const childLifecycle = {
    dirty: true,
    guard: () => {
      calls.push("guard:Child");
      return { status: "confirm", message: "Save Child?" };
    },
    save: async () => calls.push("save:Child"),
    discard: async () => calls.push("discard:Child"),
  };
  engine.registerLifecycle({ target: childTarget, lifecycle: childLifecycle });
  engine.registerLifecycle({
    target: parentTarget,
    lifecycle: {
      dirty: true,
      guard: () => {
        calls.push("guard:Parent");
        return { status: "block", reason: "Parent is locked" };
      },
      save: async () => {},
      discard: async () => {},
    },
  });
  const before = engine.getSnapshot();
  const command = {
    originId: before.panels[0].instanceId,
    panel: report.reference({ name: "Report" }),
  };

  assert.deepEqual(engine.open(command), {
    status: "rejected",
    reason: "transition-blocked",
    originId: command.originId,
    panelId: parent.instanceId,
  });
  assert.deepEqual(calls, ["guard:Child", "guard:Parent"]);
  assert.equal(engine.getSnapshot(), before);

  calls.length = 0;
  engine.registerLifecycle({
    target: parentTarget,
    lifecycle: {
      dirty: true,
      guard: () => {
        calls.push("guard:Parent");
        return { status: "confirm", message: "Save Parent?" };
      },
      save: async () => calls.push("save:Parent"),
      discard: async () => calls.push("discard:Parent"),
    },
  });
  assert.deepEqual(engine.open(command), {
    status: "confirmation-required",
    command: "open",
    panelIds: [child.instanceId, parent.instanceId],
  });
  assert.deepEqual(calls, ["guard:Child", "guard:Parent"]);
  assert.deepEqual(
    engine.getSnapshot().transition.panels.map(({ panelTitle }) => panelTitle),
    ["Child", "Parent"],
  );
  await engine.resolveTransition({ decision: "discard" });
  assert.deepEqual(calls, [
    "guard:Child",
    "guard:Parent",
    "discard:Child",
    "discard:Parent",
  ]);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ title }) => title),
    ["Root", "Report"],
  );
});

test("malformed lifecycle contracts and Guard Outcomes fail closed", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const engine = createPanelEngine({ root, panels: [editor] });
  const opened = engine.open({ panel: editor.reference({ name: "Draft" }) });
  if (opened.status !== "opened") throw new Error("Expected editor");
  const target = targetFor(engine, opened.instanceId);

  assert.throws(
    () => engine.registerLifecycle({ target, lifecycle: {} }),
    /requires guard, save, and discard functions/,
  );
  assert.throws(
    () =>
      engine.registerLifecycle({
        target,
        lifecycle: {
          dirty: "yes",
          guard: () => ({ status: "allow" }),
          save: async () => {},
          discard: async () => {},
        },
      }),
    /dirty must be a boolean/,
  );

  for (const malformed of [
    null,
    { status: "typo" },
    { status: "confirm", message: "" },
    { status: "block", reason: "" },
  ]) {
    const unregister = engine.registerLifecycle({
      target,
      lifecycle: {
        guard: () => malformed,
        save: async () => {},
        discard: async () => {},
      },
    });
    const before = engine.getSnapshot();
    assert.deepEqual(engine.close({ target }), {
      status: "rejected",
      command: "close",
      reason: "transition-blocked",
      panelId: opened.instanceId,
    });
    assert.equal(engine.getSnapshot(), before);
    unregister();
  }
});

test("Branch Replacement validates its new descriptor before saving dirty work", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const editor = definePanel({ kind: "editor", title: ({ name }) => name });
  const invalid = definePanel({
    kind: "invalid",
    title: () => {
      throw new Error("invalid replacement title");
    },
  });
  const engine = createPanelEngine({ root, panels: [editor, invalid] });
  const opened = engine.open({ panel: editor.reference({ name: "Draft" }) });
  if (opened.status !== "opened") throw new Error("Expected editor");
  let saves = 0;
  engine.registerLifecycle({
    target: targetFor(engine, opened.instanceId),
    lifecycle: {
      guard: () => ({ status: "confirm", message: "Unsaved" }),
      save: async () => {
        saves += 1;
      },
      discard: async () => {},
    },
  });
  const before = engine.getSnapshot();

  assert.throws(
    () =>
      engine.open({
        originId: before.panels[0].instanceId,
        panel: invalid.reference({}),
      }),
    /invalid replacement title/,
  );
  assert.equal(saves, 0);
  assert.equal(engine.getSnapshot(), before);
});

test("a complete persistent Panel Stack round-trips through a canonical Navigation Document", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: ({ classId, name }) => ({ name, classId }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "classId" in value &&
          typeof value.classId === "string" &&
          "name" in value &&
          typeof value.name === "string",
        decode: (value) => ({ classId: value.classId, name: value.name }),
        migrations: [],
      },
    },
  });
  const learnerPanel = definePanel({
    kind: "learner",
    title: ({ name }) => name,
    persistence: {
      mode: "navigation-with-loader",
      version: 1,
      codec: {
        encode: ({ learnerId, name }) => ({ name, learnerId }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "learnerId" in value &&
          typeof value.learnerId === "string" &&
          "name" in value &&
          typeof value.name === "string",
        decode: (value) => ({ learnerId: value.learnerId, name: value.name }),
        migrations: [],
      },
      restore: async () => ({ status: "available" }),
    },
  });
  const transientPanel = definePanel({
    kind: "transient-help",
    title: ({ title }) => title,
    persistence: { mode: "transient" },
  });
  const engine = createPanelEngine({
    root,
    panels: [classPanel, learnerPanel, transientPanel],
  });
  const openedClass = engine.open({
    panel: classPanel.reference({ classId: "class-b", name: "Biology" }),
  });
  if (openedClass.status !== "opened") throw new Error("Expected Class");
  const openedLearner = engine.open({
    originId: openedClass.instanceId,
    panel: learnerPanel.reference({ learnerId: "learner-a", name: "Ada" }),
  });
  if (openedLearner.status !== "opened") throw new Error("Expected Learner");

  const encoded = engine.encodeNavigationDocument();
  assert.equal(
    encoded,
    '{"panels":[{"descriptor":{"classId":"class-b","name":"Biology"},"kind":"class","version":1},{"descriptor":{"learnerId":"learner-a","name":"Ada"},"kind":"learner","version":1}],"version":1}',
  );
  const decoded = engine.decodeNavigationDocument(encoded);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") return;
  assert.equal(decoded.normalized, false);
  assert.deepEqual(
    decoded.references.map(({ kind, input }) => ({ kind, input })),
    [
      { kind: "class", input: { classId: "class-b", name: "Biology" } },
      {
        kind: "learner",
        input: { learnerId: "learner-a", name: "Ada" },
      },
    ],
  );
});

test("historical descriptor versions migrate deterministically while new encoding uses the newest version", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const report = definePanel({
    kind: "report",
    title: ({ reportId, view }) => `${reportId}:${view}`,
    persistence: {
      mode: "navigation",
      version: 2,
      codec: {
        encode: ({ reportId, view }) => ({ reportId, view }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "reportId" in value &&
          typeof value.reportId === "string" &&
          "view" in value &&
          typeof value.view === "string",
        decode: (value) => ({ reportId: value.reportId, view: value.view }),
        migrations: [
          {
            from: 1,
            migrate: (value) => ({
              reportId: value.id,
              view: "summary",
            }),
          },
        ],
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [report] });
  const historical = await readFile(
    new URL("./fixtures/navigation-document-v1.json", import.meta.url),
    "utf8",
  );

  const decoded = engine.decodeNavigationDocument(historical);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") return;
  assert.equal(decoded.normalized, true);
  assert.deepEqual(decoded.references[0].input, {
    reportId: "report-a",
    view: "summary",
  });
  const opened = engine.open({ panel: decoded.references[0] });
  assert.equal(opened.status, "opened");
  assert.equal(
    engine.encodeNavigationDocument(),
    '{"panels":[{"descriptor":{"reportId":"report-a","view":"summary"},"kind":"report","version":2}],"version":1}',
  );
});

test("Navigation Documents reject malformed, duplicate, oversized, unsafe, and unsupported content with safe diagnostics", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const report = definePanel({
    kind: "report",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: ({ id }) => ({ id }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "id" in value &&
          typeof value.id === "string",
        decode: (value) => ({ id: value.id }),
        migrations: [],
      },
    },
  });
  const transient = definePanel({
    kind: "transient",
    title: () => "Transient",
  });
  const engine = createPanelEngine({ root, panels: [report, transient] });
  const tooManyPanels = Array.from({ length: 33 }, () => ({
    descriptor: { id: "report-a" },
    kind: "report",
    version: 1,
  }));
  const cases = [
    ["not json", "invalid-json", "$"],
    ['{"version":1,"version":1,"panels":[]}', "duplicate-key", "$"],
    [
      '{"panels":[{"descriptor":{"customer-secret-123":"first","customer-secret-123":"second","id":"report-a"},"kind":"report","version":1}],"version":1}',
      "duplicate-key",
      "$",
    ],
    ['{"extra":true,"panels":[],"version":1}', "invalid-document", "$"],
    [
      JSON.stringify({ panels: tooManyPanels, version: 1 }),
      "too-many-panels",
      "$.panels",
    ],
    [
      JSON.stringify({
        panels: [{ descriptor: {}, kind: "missing", version: 1 }],
        version: 1,
      }),
      "unknown-kind",
      "$.panels[0].kind",
    ],
    [
      JSON.stringify({
        panels: [{ descriptor: {}, kind: "transient", version: 1 }],
        version: 1,
      }),
      "transient-kind",
      "$.panels[0].kind",
    ],
    [
      JSON.stringify({
        panels: [
          { descriptor: { id: "report-a" }, kind: "report", version: 2 },
        ],
        version: 1,
      }),
      "unsupported-codec-version",
      "$.panels[0].version",
    ],
    [
      JSON.stringify({
        panels: [{ descriptor: [], kind: "report", version: 1 }],
        version: 1,
      }),
      "invalid-descriptor",
      "$.panels[0].descriptor",
    ],
    [
      '{"panels":[{"descriptor":{"__proto__":{},"id":"report-a"},"kind":"report","version":1}],"version":1}',
      "invalid-descriptor",
      "$.panels[0].descriptor",
    ],
    ["x".repeat(16_385), "document-too-large", "$"],
  ];

  for (const [encoded, code, path] of cases) {
    assert.deepEqual(engine.decodeNavigationDocument(encoded), {
      status: "rejected",
      diagnostic: { code, path },
    });
  }
});

test("transient Panels and their descendants are omitted without reparenting persistent descendants", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const codec = {
    encode: ({ id }) => ({ id }),
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string",
    decode: (value) => ({ id: value.id }),
    migrations: [],
  };
  const parent = definePanel({
    kind: "parent",
    title: ({ id }) => id,
    persistence: { mode: "navigation", version: 1, codec },
  });
  const transient = definePanel({
    kind: "transient",
    title: () => "Transient",
  });
  const child = definePanel({
    kind: "child",
    title: ({ id }) => id,
    persistence: { mode: "navigation", version: 1, codec },
  });
  const engine = createPanelEngine({
    root,
    panels: [parent, transient, child],
  });
  const openedParent = engine.open({
    panel: parent.reference({ id: "parent-a" }),
  });
  if (openedParent.status !== "opened") throw new Error("Expected Parent");
  const openedTransient = engine.open({
    originId: openedParent.instanceId,
    panel: transient.reference({}),
  });
  if (openedTransient.status !== "opened")
    throw new Error("Expected Transient");
  engine.open({
    originId: openedTransient.instanceId,
    panel: child.reference({ id: "child-a" }),
  });

  assert.equal(
    engine.encodeNavigationDocument(),
    '{"panels":[{"descriptor":{"id":"parent-a"},"kind":"parent","version":1}],"version":1}',
  );
});

test("encoding rejects codec-invalid and structurally unsafe descriptors", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const invalidCodec = definePanel({
    kind: "invalid-codec",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: () => ({ id: 42 }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "id" in value &&
          typeof value.id === "string",
        decode: (value) => ({ id: value.id }),
        migrations: [],
      },
    },
  });
  const invalidEngine = createPanelEngine({ root, panels: [invalidCodec] });
  invalidEngine.open({ panel: invalidCodec.reference({ id: "valid-input" }) });
  assert.throws(
    () => invalidEngine.encodeNavigationDocument(),
    /descriptor codec emitted an invalid descriptor/,
  );

  const sparseCodec = definePanel({
    kind: "sparse-codec",
    title: () => "Sparse",
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: () => Array(2),
        validate: (value) => Array.isArray(value),
        decode: () => ({}),
        migrations: [],
      },
    },
  });
  const sparseEngine = createPanelEngine({ root, panels: [sparseCodec] });
  sparseEngine.open({ panel: sparseCodec.reference({}) });
  assert.throws(
    () => sparseEngine.encodeNavigationDocument(),
    /Navigation descriptor arrays must be dense JSON arrays/,
  );
});

test("persistence configuration rejects unknown modes fail-closed", () => {
  assert.throws(
    () =>
      definePanel({
        kind: "unknown-persistence",
        title: () => "Unknown",
        persistence: {
          mode: "typo",
          version: 1,
          codec: {
            encode: () => ({}),
            validate: () => true,
            decode: () => ({}),
            migrations: [],
          },
          restore: async () => ({ status: "available" }),
        },
      }),
    /Unknown Panel persistence mode/,
  );
});

test("canonical encoding preserves the documented descriptor depth and rejects accessors", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  let nested = "leaf";
  for (let depth = 0; depth < 32; depth += 1) nested = { value: nested };
  const deepPanel = definePanel({
    kind: "deep",
    title: () => "Deep",
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: () => nested,
        validate: () => true,
        decode: () => ({}),
        migrations: [],
      },
    },
  });
  const deepEngine = createPanelEngine({ root, panels: [deepPanel] });
  deepEngine.open({ panel: deepPanel.reference({}) });
  assert.doesNotThrow(() => deepEngine.encodeNavigationDocument());

  const accessorPanel = definePanel({
    kind: "accessor",
    title: () => "Accessor",
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: () =>
          Object.defineProperty({}, "id", {
            enumerable: true,
            get: () => "secret",
          }),
        validate: () => true,
        decode: () => ({}),
        migrations: [],
      },
    },
  });
  const accessorEngine = createPanelEngine({ root, panels: [accessorPanel] });
  accessorEngine.open({ panel: accessorPanel.reference({}) });
  assert.throws(
    () => accessorEngine.encodeNavigationDocument(),
    /Navigation descriptors require data properties/,
  );
});

test("restoration validates every descriptor before loading available Panels in stack order", async () => {
  const events = [];
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const codec = (kind) => ({
    encode: ({ id }) => ({ id }),
    validate: (value) => {
      events.push(`validate:${kind}`);
      return (
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "string"
      );
    },
    decode: (value) => ({ id: value.id }),
    migrations: [],
  });
  const section = definePanel({
    kind: "section",
    title: ({ id }) => id,
    persistence: { mode: "navigation", version: 1, codec: codec("section") },
  });
  const record = definePanel({
    kind: "record",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation-with-loader",
      version: 1,
      codec: codec("record"),
      restore: async ({ id }, { signal }) => {
        assert.equal(signal.aborted, false);
        events.push(`load:record:${id}`);
        return { status: "available" };
      },
    },
  });
  const detail = definePanel({
    kind: "detail",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation-with-loader",
      version: 1,
      codec: codec("detail"),
      restore: async ({ id }) => {
        events.push(`load:detail:${id}`);
        return { status: "available" };
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [section, record, detail] });
  const before = engine.getSnapshot();
  const signal = new AbortController().signal;
  const outcome = await engine.restoreNavigationDocument(
    '{"panels":[{"descriptor":{"id":"section-a"},"kind":"section","version":1},{"descriptor":{"id":"record-a"},"kind":"record","version":1},{"descriptor":{"id":"detail-a"},"kind":"detail","version":1}],"version":1}',
    { signal },
  );

  assert.deepEqual(events, [
    "validate:section",
    "validate:record",
    "validate:detail",
    "load:record:record-a",
    "load:detail:detail-a",
  ]);
  assert.equal(outcome.status, "restored");
  assert.equal(outcome.navigationIntent, "none");
  assert.equal(outcome.recovery, null);
  assert.deepEqual(
    outcome.references.map(({ kind, input }) => ({ kind, input })),
    [
      { kind: "section", input: { id: "section-a" } },
      { kind: "record", input: { id: "record-a" } },
      { kind: "detail", input: { id: "detail-a" } },
    ],
  );
  assert.equal(engine.getSnapshot(), before);
});

test("an unavailable Panel recovers the deepest available prefix without loading descendants", async () => {
  const loaded = [];
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const codec = {
    encode: ({ id }) => ({ id }),
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string",
    decode: (value) => ({ id: value.id }),
    migrations: [],
  };
  const panel = (kind, status) =>
    definePanel({
      kind,
      title: ({ id }) => id,
      persistence: {
        mode: "navigation-with-loader",
        version: 1,
        codec,
        restore: async ({ id }) => {
          loaded.push(id);
          return { status };
        },
      },
    });
  const available = panel("available", "available");
  const unavailable = panel("unavailable", "unavailable");
  const descendant = panel("descendant", "available");
  const engine = createPanelEngine({
    root,
    panels: [available, unavailable, descendant],
  });

  const outcome = await engine.restoreNavigationDocument(
    '{"panels":[{"descriptor":{"id":"available-a"},"kind":"available","version":1},{"descriptor":{"id":"unavailable-a"},"kind":"unavailable","version":1},{"descriptor":{"id":"descendant-a"},"kind":"descendant","version":1}],"version":1}',
    { signal: new AbortController().signal },
  );

  assert.deepEqual(loaded, ["available-a", "unavailable-a"]);
  assert.equal(outcome.status, "recovered");
  assert.deepEqual(
    outcome.references.map(({ kind, input }) => ({ kind, input })),
    [{ kind: "available", input: { id: "available-a" } }],
  );
  assert.deepEqual(outcome.recovery, {
    kind: "recovery-panel",
    reason: "unavailable",
    failedPanelIndex: 1,
  });
  assert.equal(outcome.navigationIntent, "replace");
});

test("restoration normalizes denied, throwing, and aborted loaders without leaking errors", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const codec = {
    encode: ({ id }) => ({ id }),
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string",
    decode: (value) => ({ id: value.id }),
    migrations: [],
  };
  const controller = new AbortController();
  const outcomes = {
    denied: async () => ({ status: "denied" }),
    throwing: async () => {
      throw new Error("secret-record-id");
    },
    aborted: async () => {
      controller.abort();
      throw new Error("secret-abort-detail");
    },
    malformed: async () => {
      return Object.defineProperty({}, "status", {
        get: () => {
          throw new Error("secret-status-detail");
        },
      });
    },
  };

  for (const [kind, restore] of Object.entries(outcomes)) {
    const definition = definePanel({
      kind,
      title: ({ id }) => id,
      persistence: {
        mode: "navigation-with-loader",
        version: 1,
        codec,
        restore,
      },
    });
    const engine = createPanelEngine({ root, panels: [definition] });
    const outcome = await engine.restoreNavigationDocument(
      `{"panels":[{"descriptor":{"id":"sensitive"},"kind":"${kind}","version":1}],"version":1}`,
      {
        signal:
          kind === "aborted" ? controller.signal : new AbortController().signal,
      },
    );
    assert.equal(outcome.status, "recovered");
    assert.deepEqual(outcome.references, []);
    assert.equal(
      outcome.recovery.reason,
      kind === "throwing" || kind === "malformed" ? "loader-failed" : kind,
    );
    assert.equal(outcome.recovery.failedPanelIndex, 0);
    assert.doesNotMatch(JSON.stringify(outcome), /secret|sensitive/);
  }
});

test("restoration retains a valid prefix for malformed descendants and normalizes migrations", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  let loads = 0;
  const panel = definePanel({
    kind: "record",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation-with-loader",
      version: 2,
      codec: {
        encode: ({ id }) => ({ id }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          "id" in value &&
          typeof value.id === "string",
        decode: (value) => ({ id: value.id }),
        migrations: [
          {
            from: 1,
            migrate: (value) => ({ id: value.legacyId }),
          },
        ],
      },
      restore: async () => {
        loads += 1;
        return { status: "available" };
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [panel] });

  const migrated = await engine.restoreNavigationDocument(
    '{"panels":[{"descriptor":{"legacyId":"record-a"},"kind":"record","version":1}],"version":1}',
    { signal: new AbortController().signal },
  );
  assert.equal(migrated.status, "restored");
  assert.equal(migrated.navigationIntent, "replace");
  assert.deepEqual(migrated.references[0].input, { id: "record-a" });
  assert.equal(loads, 1);

  const partial = await engine.restoreNavigationDocument(
    '{"panels":[{"descriptor":{"id":"record-a"},"kind":"record","version":2},{"descriptor":{"private":"secret"},"kind":"record","version":2}],"version":1}',
    { signal: new AbortController().signal },
  );
  assert.equal(partial.status, "recovered");
  assert.equal(partial.recovery.reason, "invalid-document");
  assert.equal(partial.recovery.failedPanelIndex, 1);
  assert.deepEqual(partial.references[0].input, { id: "record-a" });
  assert.equal(loads, 1);
  assert.doesNotMatch(JSON.stringify(partial), /private|secret/);

  const malformed = await engine.restoreNavigationDocument("not-json", {
    signal: new AbortController().signal,
  });
  assert.equal(malformed.status, "recovered");
  assert.deepEqual(malformed.references, []);
  assert.deepEqual(malformed.recovery, {
    kind: "recovery-panel",
    reason: "invalid-document",
    failedPanelIndex: null,
  });
});

test("an aborted restoration retains navigation-only Panels before the next loader", async () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const codec = {
    encode: ({ id }) => ({ id }),
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string",
    decode: (value) => ({ id: value.id }),
    migrations: [],
  };
  const section = definePanel({
    kind: "section",
    title: ({ id }) => id,
    persistence: { mode: "navigation", version: 1, codec },
  });
  const record = definePanel({
    kind: "record",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation-with-loader",
      version: 1,
      codec,
      restore: async () => ({ status: "available" }),
    },
  });
  const engine = createPanelEngine({ root, panels: [section, record] });
  const controller = new AbortController();
  controller.abort();

  const outcome = await engine.restoreNavigationDocument(
    '{"panels":[{"descriptor":{"id":"section-a"},"kind":"section","version":1},{"descriptor":{"id":"record-a"},"kind":"record","version":1}],"version":1}',
    { signal: controller.signal },
  );

  assert.equal(outcome.status, "recovered");
  assert.deepEqual(
    outcome.references.map(({ kind }) => kind),
    ["section"],
  );
  assert.deepEqual(outcome.recovery, {
    kind: "recovery-panel",
    reason: "aborted",
    failedPanelIndex: 1,
  });
});

test("a Navigation Document round-trips through the versioned navigation parameter", () => {
  const document =
    '{"panels":[{"descriptor":{"id":"section-a"},"kind":"section","version":1}],"version":1}';
  const parameter = encodeNavigationParameter(document);

  assert.match(parameter, /^v1\.[A-Za-z0-9_-]+$/);
  assert.equal(parameter.includes("="), false);
  assert.deepEqual(decodeNavigationParameter(parameter), {
    status: "decoded",
    document,
  });
});

test("the navigation parameter encodes non-ASCII descriptors without padding", () => {
  const document = '{"panels":[],"version":1,"note":"Ada — Lovelace ✓"}';
  const parameter = encodeNavigationParameter(document);

  assert.match(parameter, /^v1\.[A-Za-z0-9_-]+$/);
  assert.equal(decodeNavigationParameter(parameter).document, document);
});

test("the navigation parameter rejects malformed values with typed diagnostics", () => {
  const rejections = [
    ["", "missing-prefix"],
    ["eyJwYW5lbHMiOltdfQ", "missing-prefix"],
    ["v2.eyJwYW5lbHMiOltdfQ", "unsupported-parameter-version"],
    ["v1.", "invalid-base64url"],
    ["v1.not base64url!", "invalid-base64url"],
    ["v1.eyJwYW5lbHMiOltdfQ==", "invalid-base64url"],
    [`v1.${"A".repeat(30_000)}`, "parameter-too-large"],
  ];

  for (const [value, code] of rejections) {
    const outcome = decodeNavigationParameter(value);
    assert.equal(
      outcome.status,
      "rejected",
      `expected ${value} to be rejected`,
    );
    assert.deepEqual(outcome.diagnostic, { code, path: "$" });
  }
});

test("the navigation parameter refuses to encode an oversized Navigation Document", () => {
  const oversized = `{"panels":[],"version":1,"pad":"${"a".repeat(17_000)}"}`;

  assert.throws(
    () => encodeNavigationParameter(oversized),
    /Navigation Document exceeds the byte limit/,
  );
});

test("the navigation parameter rejects encoded bytes that are not valid UTF-8", () => {
  const outcome = decodeNavigationParameter("v1._w");

  assert.equal(outcome.status, "rejected");
  assert.deepEqual(outcome.diagnostic, { code: "invalid-utf8", path: "$" });
});

function openThreePanelStack() {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    deduplication: "reuse",
    key: ({ classId }) => classId,
    title: ({ name }) => name,
  });
  const learner = definePanel({
    kind: "learner",
    deduplication: "allow-many",
    title: ({ name }) => name,
  });
  const engine = createPanelEngine({ root, panels: [classPanel, learner] });
  engine.open({
    originId: engine.getSnapshot().activePanelId,
    panel: classPanel.reference({ classId: "a", name: "A" }),
  });
  engine.open({
    originId: engine.getSnapshot().activePanelId,
    panel: learner.reference({ learnerId: "ada", name: "Ada" }),
  });
  return { engine, classPanel, learner };
}

test("a Canvas presents every Panel on desktop by default", () => {
  const { engine } = openThreePanelStack();
  const snapshot = engine.getSnapshot();

  assert.equal(snapshot.breakpoint, "desktop");
  assert.deepEqual(
    snapshot.visiblePanelIds,
    snapshot.panels.map(({ instanceId }) => instanceId),
  );
});

test("tablet presents the Active Panel plus one previous-context Panel", () => {
  const { engine } = openThreePanelStack();

  assert.deepEqual(engine.setPresentation({ breakpoint: "tablet" }), {
    status: "updated",
    breakpoint: "tablet",
  });

  const snapshot = engine.getSnapshot();
  assert.deepEqual(
    snapshot.visiblePanelIds,
    snapshot.panels.slice(1).map(({ instanceId }) => instanceId),
  );
});

test("mobile presents exactly one interactive focused Panel", () => {
  const { engine } = openThreePanelStack();
  engine.setPresentation({ breakpoint: "mobile" });
  const snapshot = engine.getSnapshot();

  assert.deepEqual(snapshot.visiblePanelIds, [snapshot.activePanelId]);
  assert.equal(snapshot.visiblePanelIds.length, 1);
});

test("a Root-only Canvas presents the Root Panel at every breakpoint", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const engine = createPanelEngine({ root, panels: [] });

  for (const breakpoint of ["desktop", "tablet", "mobile"]) {
    engine.setPresentation({ breakpoint });
    const snapshot = engine.getSnapshot();
    assert.deepEqual(snapshot.visiblePanelIds, [snapshot.activePanelId]);
  }
});

test("changing presentation never mutates stack, activation, or transition state", () => {
  const { engine } = openThreePanelStack();
  const before = engine.getSnapshot();

  engine.setPresentation({ breakpoint: "mobile" });
  engine.setPresentation({ breakpoint: "tablet" });
  engine.setPresentation({ breakpoint: "desktop" });
  const after = engine.getSnapshot();

  assert.equal(after.version, before.version);
  assert.equal(after.panels, before.panels);
  assert.equal(after.activePanelId, before.activePanelId);
  assert.equal(after.deepestPanelId, before.deepestPanelId);
  assert.equal(after.transition, before.transition);
  assert.deepEqual(after.visiblePanelIds, before.visiblePanelIds);
});

test("re-declaring the current breakpoint is a no-op that does not notify", () => {
  const { engine } = openThreePanelStack();
  engine.setPresentation({ breakpoint: "mobile" });
  const snapshot = engine.getSnapshot();
  let notifications = 0;
  engine.subscribe(() => {
    notifications += 1;
  });

  assert.deepEqual(engine.setPresentation({ breakpoint: "mobile" }), {
    status: "unchanged",
    breakpoint: "mobile",
  });
  assert.equal(notifications, 0);
  assert.equal(engine.getSnapshot(), snapshot);
});

test("activating an earlier Panel re-resolves visibility at the current breakpoint", () => {
  const { engine } = openThreePanelStack();
  engine.setPresentation({ breakpoint: "mobile" });
  const rootRef = engine.getSnapshot().panels[0].instanceRef;

  engine.activate({ target: rootRef });
  const snapshot = engine.getSnapshot();

  assert.equal(snapshot.activePanelId, rootRef.instanceId);
  assert.deepEqual(snapshot.visiblePanelIds, [rootRef.instanceId]);
  assert.equal(snapshot.panels.length, 3);
});

test("an unsupported breakpoint is rejected without changing presentation", () => {
  const { engine } = openThreePanelStack();
  engine.setPresentation({ breakpoint: "tablet" });

  assert.deepEqual(engine.setPresentation({ breakpoint: "watch" }), {
    status: "rejected",
    reason: "unsupported-breakpoint",
  });
  assert.equal(engine.getSnapshot().breakpoint, "tablet");
});

test("subscribers observe a breakpoint change exactly once", () => {
  const { engine } = openThreePanelStack();
  let notifications = 0;
  engine.subscribe(() => {
    notifications += 1;
  });

  engine.setPresentation({ breakpoint: "mobile" });

  assert.equal(notifications, 1);
});

test("each snapshot reports the navigation intent that produced it", () => {
  const { engine } = openThreePanelStack();

  assert.equal(engine.getSnapshot().navigationIntent, "push");

  const rootRef = engine.getSnapshot().panels[0].instanceRef;
  engine.activate({ target: rootRef });
  assert.equal(engine.getSnapshot().navigationIntent, "replace");

  engine.setPresentation({ breakpoint: "mobile" });
  assert.equal(
    engine.getSnapshot().navigationIntent,
    "none",
    "sizing is not meaningful navigation",
  );
});

test("a new Canvas starts with no navigation intent to replay", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const engine = createPanelEngine({ root, panels: [] });

  assert.equal(engine.getSnapshot().navigationIntent, "none");
});

test("closing and collapsing a branch are meaningful persistent navigation", () => {
  const { engine } = openThreePanelStack();
  const middle = engine.getSnapshot().panels[1].instanceRef;

  engine.collapse({ target: middle });
  assert.equal(engine.getSnapshot().navigationIntent, "push");

  engine.close({ target: engine.getSnapshot().panels[1].instanceRef });
  assert.equal(engine.getSnapshot().navigationIntent, "push");
});

test("an update carries the navigation intent its Panel Kind declares", () => {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const quiet = definePanel({
    kind: "quiet",
    title: ({ name }) => name,
    update: {
      validate: (update) => typeof update === "string",
      validateResult: (value) => typeof value?.name === "string",
      apply: (current, update) => ({ ...current, name: update }),
      navigation: "none",
    },
  });
  const engine = createPanelEngine({ root, panels: [quiet] });
  const opened = engine.open({
    originId: engine.getSnapshot().activePanelId,
    panel: quiet.reference({ name: "Before" }),
  });

  engine.update({
    definition: quiet,
    target: engine
      .getSnapshot()
      .panels.find(({ instanceId }) => instanceId === opened.instanceId)
      .instanceRef,
    update: "After",
  });

  assert.equal(engine.getSnapshot().navigationIntent, "none");
});

function dirtyLifecycle(
  engine,
  panelRef,
  outcome = { status: "confirm", message: "Unsaved work" },
) {
  return engine.registerLifecycle({
    target: panelRef,
    lifecycle: {
      dirty: true,
      guard: () => outcome,
      save: async () => ({ status: "saved" }),
      discard: async () => ({ status: "discarded" }),
    },
  });
}

test("restoring the current Panel Stack changes nothing", () => {
  const { engine, classPanel, learner } = openThreePanelStack();
  const before = engine.getSnapshot();

  const outcome = engine.restoreStack({
    references: [
      classPanel.reference({ classId: "a", name: "A" }),
      learner.reference({ learnerId: "ada", name: "Ada" }),
    ],
  });

  assert.deepEqual(outcome, {
    status: "unchanged",
    command: "restore",
    navigationIntent: "none",
  });
  assert.equal(engine.getSnapshot(), before);
});

test("restoring a shorter stack removes the divergent tail in one transition", () => {
  const { engine, classPanel } = openThreePanelStack();
  const removedId = engine.getSnapshot().panels[2].instanceId;
  const retainedId = engine.getSnapshot().panels[1].instanceId;

  const outcome = engine.restoreStack({
    references: [classPanel.reference({ classId: "a", name: "A" })],
  });

  assert.equal(outcome.status, "restored");
  assert.deepEqual(outcome.removedPanelIds, [removedId]);
  assert.deepEqual(outcome.openedPanelIds, []);
  assert.equal(outcome.activePanelId, retainedId);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ instanceId }) => instanceId),
    [engine.getSnapshot().panels[0].instanceId, retainedId],
  );
});

test("restoring preserves the identity of every retained prefix Panel", () => {
  const { engine, classPanel, learner } = openThreePanelStack();
  const prefixIds = engine
    .getSnapshot()
    .panels.slice(0, 2)
    .map(({ instanceId }) => instanceId);

  engine.restoreStack({
    references: [
      classPanel.reference({ classId: "a", name: "A" }),
      learner.reference({ learnerId: "grace", name: "Grace" }),
    ],
  });

  assert.deepEqual(
    engine
      .getSnapshot()
      .panels.slice(0, 2)
      .map(({ instanceId }) => instanceId),
    prefixIds,
  );
  assert.equal(engine.getSnapshot().panels.length, 3);
  assert.equal(engine.getSnapshot().panels[2].title, "Grace");
});

test("restoring a divergent branch removes the old tail and opens the new one", () => {
  const { engine, classPanel } = openThreePanelStack();

  const outcome = engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  assert.equal(outcome.status, "restored");
  assert.equal(outcome.removedPanelIds.length, 2);
  assert.equal(outcome.openedPanelIds.length, 1);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ title }) => title),
    ["Classes", "B"],
  );
});

test("restoring past dirty Panels proposes exactly one Guarded Transition", () => {
  const { engine, classPanel } = openThreePanelStack();
  dirtyLifecycle(engine, engine.getSnapshot().panels[1].instanceRef);
  dirtyLifecycle(engine, engine.getSnapshot().panels[2].instanceRef);

  const outcome = engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  assert.equal(outcome.status, "confirmation-required");
  assert.equal(outcome.command, "restore");
  assert.equal(outcome.panelIds.length, 2);
  assert.equal(engine.getSnapshot().transition.panels.length, 2);
  assert.equal(engine.getSnapshot().panels.length, 3, "nothing commits yet");
});

test("discarding a restoration transition completes the target stack", async () => {
  const { engine, classPanel } = openThreePanelStack();
  dirtyLifecycle(engine, engine.getSnapshot().panels[2].instanceRef);
  engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  const resolution = await engine.resolveTransition({ decision: "discard" });

  assert.equal(resolution.status, "committed");
  assert.equal(resolution.command, "restore");
  assert.equal(resolution.outcome.status, "restored");
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ title }) => title),
    ["Classes", "B"],
  );
  assert.equal(engine.getSnapshot().transition, null);
});

test("staying on a restoration transition leaves the Panel Stack untouched", async () => {
  const { engine, classPanel } = openThreePanelStack();
  dirtyLifecycle(engine, engine.getSnapshot().panels[2].instanceRef);
  const before = engine.getSnapshot().panels;
  engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  await engine.resolveTransition({ decision: "stay" });

  assert.equal(engine.getSnapshot().panels, before);
  assert.equal(engine.getSnapshot().transition, null);
});

test("a blocking guard rejects restoration without proposing a dialog", () => {
  const { engine, classPanel } = openThreePanelStack();
  const blockedId = engine.getSnapshot().panels[2].instanceId;
  dirtyLifecycle(engine, engine.getSnapshot().panels[2].instanceRef, {
    status: "block",
    reason: "Upload in progress",
  });

  const outcome = engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  assert.deepEqual(outcome, {
    status: "rejected",
    command: "restore",
    reason: "transition-blocked",
    panelId: blockedId,
  });
  assert.equal(engine.getSnapshot().transition, null);
});

test("restoration is refused while another transition is pending", () => {
  const { engine, classPanel } = openThreePanelStack();
  dirtyLifecycle(engine, engine.getSnapshot().panels[2].instanceRef);
  engine.close({ target: engine.getSnapshot().panels[2].instanceRef });

  const outcome = engine.restoreStack({
    references: [classPanel.reference({ classId: "b", name: "B" })],
  });

  assert.deepEqual(outcome, {
    status: "rejected",
    command: "restore",
    reason: "transition-in-progress",
  });
});

test("restoration records the navigation intent its caller asked for", () => {
  const { engine, classPanel } = openThreePanelStack();

  engine.restoreStack({
    references: [classPanel.reference({ classId: "a", name: "A" })],
    navigationIntent: "replace",
  });

  assert.equal(engine.getSnapshot().navigationIntent, "replace");
});

test("restoration refuses a Panel Kind the registry does not know", () => {
  const { engine } = openThreePanelStack();
  const foreign = definePanel({ kind: "foreign", title: () => "Foreign" });

  const outcome = engine.restoreStack({
    references: [foreign.reference({})],
  });

  assert.deepEqual(outcome, {
    status: "rejected",
    command: "restore",
    reason: "invalid-panel-reference",
    panelKind: "foreign",
  });
});

// A codec persists the minimal identifier and nothing else, exactly as the
// navigation rule requires, so every live Panel input below is richer than its
// own decoded reference — the shape a traversal actually hands `restoreStack`.
function openPersistedStack(makeInput = (id) => ({ id })) {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const item = definePanel({
    kind: "item",
    deduplication: "reuse",
    key: ({ id }) => id,
    title: (input) => input.title ?? input.id,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: ({ id }) => ({ id }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          typeof value.id === "string" &&
          Object.keys(value).length === 1,
        decode: ({ id }) => ({ id }),
        migrations: [],
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [item] });
  engine.open({ panel: item.reference(makeInput("a")) });
  engine.open({ panel: item.reference(makeInput("b")) });
  const decoded = engine.decodeNavigationDocument(
    engine.encodeNavigationDocument(),
  );
  assert.equal(decoded.status, "decoded");
  return { engine, item, references: decoded.references };
}

for (const [shape, makeInput] of [
  ["carries nothing the codec omits", (id) => ({ id })],
  ["carries a fetched record's title", (id) => ({ id, title: `Item ${id}` })],
  ["carries an undefined-valued property", (id) => ({ id, title: undefined })],
]) {
  test(`restoration keeps a Panel whose live input ${shape}`, () => {
    const { engine, references } = openPersistedStack(makeInput);
    const retainedId = engine.getSnapshot().panels[1].instanceId;
    const removedId = engine.getSnapshot().panels[2].instanceId;

    const outcome = engine.restoreStack({
      references: references.slice(0, 1),
    });

    assert.equal(outcome.status, "restored");
    assert.deepEqual(outcome.removedPanelIds, [removedId]);
    assert.deepEqual(outcome.openedPanelIds, []);
    assert.deepEqual(
      engine.getSnapshot().panels.map(({ instanceId }) => instanceId),
      [engine.getSnapshot().panels[0].instanceId, retainedId],
    );
  });
}

test("a retained Panel keeps the live input the codec could not carry", () => {
  const { engine, references } = openPersistedStack((id) => ({
    id,
    title: `Item ${id}`,
  }));

  engine.restoreStack({ references: references.slice(0, 1) });

  const retained = engine.getSnapshot().panels[1];
  assert.equal(retained.title, "Item a");
  assert.deepEqual(retained.reference.input, { id: "a", title: "Item a" });
});

test("a retained Panel's Transition Guard is never consulted", () => {
  const { engine, references } = openPersistedStack((id) => ({
    id,
    title: `Item ${id}`,
  }));
  let guarded = 0;
  engine.registerLifecycle({
    target: engine.getSnapshot().panels[1].instanceRef,
    lifecycle: {
      dirty: true,
      guard: () => {
        guarded += 1;
        return { status: "confirm", message: "Unsaved work" };
      },
      save: async () => ({ status: "saved" }),
      discard: async () => ({ status: "discarded" }),
    },
  });

  const outcome = engine.restoreStack({ references: references.slice(0, 1) });

  assert.equal(outcome.status, "restored");
  assert.equal(guarded, 0);
  assert.equal(engine.getSnapshot().transition, null);
});

test("restoration rebuilds a Panel whose persisted view state changed", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const record = definePanel({
    kind: "record",
    deduplication: "allow-many",
    key: ({ id }) => id,
    title: ({ id, tab }) => `${id}/${tab}`,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: ({ id, tab }) => ({ id, tab }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          typeof value.id === "string" &&
          typeof value.tab === "string",
        decode: ({ id, tab }) => ({ id, tab }),
        migrations: [],
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [record] });
  engine.open({ panel: record.reference({ id: "a", tab: "notes" }) });
  const staleId = engine.getSnapshot().panels[1].instanceId;

  const outcome = engine.restoreStack({
    references: [record.reference({ id: "a", tab: "files" })],
  });

  assert.equal(outcome.status, "restored");
  assert.deepEqual(outcome.removedPanelIds, [staleId]);
  assert.equal(outcome.openedPanelIds.length, 1);
  assert.equal(engine.getSnapshot().panels[1].title, "a/files");
});

test("restoration compares whole inputs for a transient Panel Kind", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const note = definePanel({
    kind: "note",
    title: ({ body }) => body,
  });
  const engine = createPanelEngine({ root, panels: [note] });
  engine.open({ panel: note.reference({ body: "First" }) });
  const staleId = engine.getSnapshot().panels[1].instanceId;

  const outcome = engine.restoreStack({
    references: [note.reference({ body: "Second" })],
  });

  assert.equal(outcome.status, "restored");
  assert.deepEqual(outcome.removedPanelIds, [staleId]);
  assert.equal(engine.getSnapshot().panels[1].title, "Second");
});

test("a throwing codec leaves restoration comparing whole inputs", () => {
  const root = defineRootPanel({ kind: "root", title: "Root" });
  const item = definePanel({
    kind: "item",
    title: ({ id }) => id,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: () => {
          throw new Error("Codec is broken");
        },
        validate: () => true,
        decode: ({ id }) => ({ id }),
        migrations: [],
      },
    },
  });
  const engine = createPanelEngine({ root, panels: [item] });
  engine.open({ panel: item.reference({ id: "a" }) });
  engine.open({ panel: item.reference({ id: "b" }) });
  const retainedId = engine.getSnapshot().panels[1].instanceId;
  const removedId = engine.getSnapshot().panels[2].instanceId;

  const outcome = engine.restoreStack({
    references: [item.reference({ id: "a" })],
  });

  assert.equal(outcome.status, "restored");
  assert.deepEqual(outcome.removedPanelIds, [removedId]);
  assert.deepEqual(
    engine.getSnapshot().panels.map(({ instanceId }) => instanceId),
    [engine.getSnapshot().panels[0].instanceId, retainedId],
  );
});

test("a Panel Kind may declare its own width, and a Kind that does not is unchanged", () => {
  const declared = definePanel({
    kind: "declared-width",
    title: () => "Declared",
    width: { resting: "28rem", active: " min(48rem, 92vw) " },
  });
  const restingOnly = definePanel({
    kind: "resting-width",
    title: () => "Resting",
    width: { resting: "calc(100% / 3)" },
  });
  const activeOnly = definePanel({
    kind: "active-width",
    title: () => "Active",
    width: { active: "var(--app-panel-wide)" },
  });
  const undeclared = definePanel({
    kind: "undeclared-width",
    title: () => "Undeclared",
  });

  // Trimmed, frozen, and carried as data: `core` renders nothing, so all it
  // does with a width is validate it and hand it on.
  assert.deepEqual(declared.width, {
    resting: "28rem",
    active: "min(48rem, 92vw)",
  });
  assert.equal(Object.isFrozen(declared.width), true);
  assert.deepEqual(restingOnly.width, { resting: "calc(100% / 3)" });
  assert.deepEqual(activeOnly.width, { active: "var(--app-panel-wide)" });

  // A Kind that declares nothing carries no `width` key at all, rather than one
  // holding `undefined`.
  assert.equal("width" in undeclared, false);
  assert.equal(undeclared.width, undefined);
});

test("a declared Panel width is refused at definition time unless it is a plain CSS length", () => {
  const declaring = (width) => () =>
    definePanel({ kind: "hostile-width", title: () => "Hostile", width });

  assert.throws(
    declaring({}),
    /must name a resting or an active width/,
    "a declaration that declares nothing is the silent case, not a width",
  );
  assert.throws(declaring({ resting: 320 }), /must be CSS length strings/);
  assert.throws(declaring({ resting: "   " }), /plain CSS length values/);
  // Everything a style attribute could read as more than one value.
  for (const hostile of [
    "28rem; --canvas-surface: red",
    '28rem" onmouseover="alert(1)',
    "28rem !important",
    "url(https://example.test/pixel.png)",
    "URL( /x )",
    "calc(100% /* comment */ - 1rem)",
    "min(24rem, 84vw",
    "attr(data-width)@media",
    `${"1".repeat(129)}px`,
  ]) {
    assert.throws(
      declaring({ resting: hostile }),
      /plain CSS length values/,
      `a width of ${hostile} must be refused`,
    );
    assert.throws(declaring({ active: hostile }), /plain CSS length values/);
  }
});

function windowedEngine() {
  const root = defineRootPanel({ kind: "classes", title: "Classes" });
  const classPanel = definePanel({
    kind: "class",
    title: ({ name }) => name,
    persistence: {
      mode: "navigation",
      version: 1,
      codec: {
        encode: ({ name }) => ({ name }),
        validate: (value) =>
          typeof value === "object" &&
          value !== null &&
          typeof value.name === "string",
        decode: (value) => ({ name: value.name }),
        migrations: [],
      },
    },
  });
  const helpPanel = definePanel({
    kind: "help",
    title: () => "Help",
    persistence: { mode: "transient" },
  });
  const engine = createPanelEngine({ root, panels: [classPanel, helpPanel] });
  for (const name of ["Class A", "Class B"]) {
    engine.open({ panel: classPanel.reference({ name }) });
  }
  const [rootPanel, first, second] = engine.getSnapshot().panels;
  return { engine, classPanel, helpPanel, rootPanel, first, second };
}

function windowLayout(engine) {
  const { maximizedPanelId, minimizedPanelIds } = engine.getSnapshot();
  return { maximizedPanelId, minimizedPanelIds: [...minimizedPanelIds] };
}

test("maximizing a Panel minimizes every other, and restoring any Panel returns the default layout", () => {
  const { engine, rootPanel, first, second } = windowedEngine();
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });
  const before = engine.getSnapshot();

  const maximized = engine.setWindowState({
    target: first.instanceRef,
    state: "maximized",
  });
  assert.deepEqual(maximized, {
    status: "updated",
    command: "setWindowState",
    panelId: first.instanceId,
    windowState: "maximized",
    navigationIntent: "replace",
  });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: first.instanceId,
    minimizedPanelIds: [rootPanel.instanceId, second.instanceId],
  });
  // Presentation, not navigation: the stack and the Active Panel are untouched.
  assert.equal(engine.getSnapshot().panels, before.panels);
  assert.equal(engine.getSnapshot().activePanelId, before.activePanelId);
  assert.equal(engine.getSnapshot().navigationIntent, "replace");

  assert.equal(
    engine.setWindowState({ target: first.instanceRef, state: "maximized" })
      .status,
    "unchanged",
  );
  // A Panel that is already minimized because another is maximized stays so.
  assert.equal(
    engine.setWindowState({ target: second.instanceRef, state: "minimized" })
      .status,
    "unchanged",
  );

  // Restoring one of the strips leaves the maximize entirely.
  const restored = engine.setWindowState({
    target: rootPanel.instanceRef,
    state: "normal",
  });
  assert.equal(restored.status, "updated");
  assert.equal(restored.windowState, "normal");
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });

  engine.setWindowState({ target: second.instanceRef, state: "maximized" });
  engine.setWindowState({ target: second.instanceRef, state: "normal" });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });
});

test("minimizing is per Panel, and minimizing the maximized Panel gives the others their width back", () => {
  const { engine, rootPanel, first, second } = windowedEngine();
  engine.setWindowState({ target: second.instanceRef, state: "minimized" });
  engine.setWindowState({ target: rootPanel.instanceRef, state: "minimized" });
  // Kept in stack order whatever order they were minimized in.
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [rootPanel.instanceId, second.instanceId],
  });
  engine.setWindowState({ target: second.instanceRef, state: "normal" });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [rootPanel.instanceId],
  });

  engine.setWindowState({ target: first.instanceRef, state: "maximized" });
  const minimized = engine.setWindowState({
    target: first.instanceRef,
    state: "minimized",
  });
  assert.equal(minimized.windowState, "minimized");
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [first.instanceId],
  });
});

test("any change to which Panels are open returns every Panel to normal, and activation keeps the layout", () => {
  const { engine, classPanel, rootPanel, first, second } = windowedEngine();
  engine.setWindowState({ target: first.instanceRef, state: "maximized" });

  engine.activate({ target: rootPanel.instanceRef });
  assert.equal(engine.getSnapshot().maximizedPanelId, first.instanceId);

  engine.open({
    originId: second.instanceId,
    panel: classPanel.reference({ name: "Class C" }),
  });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });

  engine.setWindowState({ target: first.instanceRef, state: "minimized" });
  engine.close({
    target: targetFor(engine, engine.getSnapshot().deepestPanelId),
  });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });

  engine.setWindowState({ target: second.instanceRef, state: "maximized" });
  engine.collapse({ target: first.instanceRef });
  assert.deepEqual(windowLayout(engine), {
    maximizedPanelId: null,
    minimizedPanelIds: [],
  });
});

test("a Window State command refuses a Ref it cannot honour, and waits out a Guarded Transition", () => {
  const { engine, first, second } = windowedEngine();
  const other = windowedEngine();

  const foreign = engine.setWindowState({
    target: other.first.instanceRef,
    state: "maximized",
  });
  assert.equal(foreign.status, "rejected");
  assert.equal(foreign.reason, "foreign-workspace");

  const fabricated = engine.setWindowState({
    target: { ...first.instanceRef },
    state: "maximized",
  });
  assert.equal(fabricated.reason, "invalid-panel-reference");

  engine.registerLifecycle({
    target: second.instanceRef,
    lifecycle: {
      guard: () => ({ status: "confirm", message: "Unsaved" }),
      save: async () => {},
      discard: async () => {},
    },
  });
  assert.equal(
    engine.close({ target: second.instanceRef }).status,
    "confirmation-required",
  );
  const during = engine.setWindowState({
    target: first.instanceRef,
    state: "maximized",
  });
  assert.equal(during.reason, "transition-in-progress");
  assert.equal(engine.getSnapshot().maximizedPanelId, null);
});

test("a stale Ref is refused, and an unknown Window State throws", () => {
  const { engine, first, second } = windowedEngine();
  engine.close({ target: second.instanceRef });
  const stale = engine.setWindowState({
    target: second.instanceRef,
    state: "minimized",
  });
  assert.equal(stale.reason, "stale-panel");
  assert.throws(
    () => engine.setWindowState({ target: first.instanceRef, state: "docked" }),
    TypeError,
  );
});

test("a default layout keeps the version 1 document, and a Window State round-trips as version 2", async () => {
  const { engine, helpPanel, rootPanel, first, second } = windowedEngine();
  const plain = engine.encodeNavigationDocument();
  assert.equal(JSON.parse(plain).version, 1);
  assert.deepEqual(Object.keys(JSON.parse(plain)), ["panels", "version"]);

  engine.setWindowState({ target: first.instanceRef, state: "maximized" });
  const maximized = engine.encodeNavigationDocument();
  assert.deepEqual(JSON.parse(maximized), {
    panels: JSON.parse(plain).panels,
    version: 2,
    windows: { maximized: 1 },
  });
  const decoded = engine.decodeNavigationDocument(maximized);
  assert.equal(decoded.status, "decoded");
  assert.deepEqual(decoded.windows, {
    maximizedIndex: 1,
    minimizedIndices: [0, 2],
  });
  const restored = await engine.restoreNavigationDocument(maximized, {
    signal: new AbortController().signal,
  });
  assert.deepEqual(restored.windows, decoded.windows);

  engine.setWindowState({ target: first.instanceRef, state: "normal" });
  engine.setWindowState({ target: rootPanel.instanceRef, state: "minimized" });
  engine.setWindowState({ target: second.instanceRef, state: "minimized" });
  assert.deepEqual(JSON.parse(engine.encodeNavigationDocument()).windows, {
    minimized: [0, 2],
  });

  // A Window State past the first transient Panel has nowhere to go.
  engine.setWindowState({ target: rootPanel.instanceRef, state: "normal" });
  engine.setWindowState({ target: second.instanceRef, state: "normal" });
  engine.open({ panel: helpPanel.reference({}) });
  const help = engine.getSnapshot().panels.at(-1);
  engine.setWindowState({ target: help.instanceRef, state: "minimized" });
  assert.equal(JSON.parse(engine.encodeNavigationDocument()).version, 1);

  // A fresh Workspace takes the stack and the layout together.
  // A Ref is only honoured by the engine whose definitions issued it, so the
  // fresh Workspace decodes the document itself.
  const fresh = windowedEngine().engine;
  fresh.close({ target: fresh.getSnapshot().panels[1].instanceRef });
  const freshDecoded = fresh.decodeNavigationDocument(maximized);
  const outcome = fresh.restoreStack({
    references: freshDecoded.references,
    windows: freshDecoded.windows,
  });
  assert.equal(outcome.status, "restored");
  const panels = fresh.getSnapshot().panels;
  assert.equal(fresh.getSnapshot().maximizedPanelId, panels[1].instanceId);
  assert.deepEqual(
    [...fresh.getSnapshot().minimizedPanelIds],
    [panels[0].instanceId, panels[2].instanceId],
  );

  // The same stack with a different layout is still applied.
  const same = fresh.restoreStack({
    references: freshDecoded.references,
    navigationIntent: "none",
    windows: { maximizedIndex: null, minimizedIndices: [] },
  });
  assert.equal(same.status, "unchanged");
  assert.equal(fresh.getSnapshot().maximizedPanelId, null);
  assert.equal(fresh.getSnapshot().navigationIntent, "none");
});

test("a malformed Window State layout fails the whole document closed", () => {
  const { engine } = windowedEngine();
  const panels = JSON.parse(engine.encodeNavigationDocument()).panels;
  const document = (fields) => JSON.stringify({ panels, ...fields });

  for (const [fields, path] of [
    [{ version: 2 }, "$"],
    [{ version: 1, windows: { maximized: 0 } }, "$"],
    [{ version: 2, windows: { maximized: 3 } }, "$.windows.maximized"],
    [{ version: 2, windows: { maximized: -1 } }, "$.windows.maximized"],
    [{ version: 2, windows: { maximized: 1.5 } }, "$.windows.maximized"],
    [{ version: 2, windows: { minimized: [] } }, "$.windows.minimized"],
    [{ version: 2, windows: { minimized: [2, 1] } }, "$.windows.minimized"],
    [{ version: 2, windows: { minimized: [1, 1] } }, "$.windows.minimized"],
    [{ version: 2, windows: { minimized: [0, 9] } }, "$.windows.minimized"],
    [{ version: 2, windows: { maximized: 1, minimized: [0] } }, "$.windows"],
    [{ version: 2, windows: [] }, "$.windows"],
    [{ version: 2, windows: null }, "$.windows"],
  ]) {
    const decoded = engine.decodeNavigationDocument(document(fields));
    assert.equal(decoded.status, "rejected", JSON.stringify(fields));
    assert.deepEqual(
      decoded.diagnostic,
      { code: "invalid-document", path },
      JSON.stringify(fields),
    );
  }
  const future = engine.decodeNavigationDocument(document({ version: 3 }));
  assert.equal(future.diagnostic.code, "unsupported-schema");
});
