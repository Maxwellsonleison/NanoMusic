import { parse } from "acorn";

type AstNode = { type: string; [key: string]: any };
type Scope = "local" | "module" | "host";

export type ScriptOpcode =
  | { kind: "push"; value: unknown }
  | { kind: "load"; scope: Scope; name: string }
  | { kind: "store"; scope: Exclude<Scope, "host">; name: string; operator: string }
  | { kind: "store-shared-member"; name: string; operator: string }
  | { kind: "store-this-layer-member"; name: "origin" | "position"; operator: string }
  | { kind: "store-scene-layer-member"; selector: string | number; name: "visible"; operator: "=" }
  | { kind: "store-script-property"; name: string; operator: string }
  | { kind: "array"; length: number }
  | { kind: "member"; name?: string; computed: boolean }
  | { kind: "store-value-member"; name: "x" | "y" | "z" | "w"; operator: string }
  | { kind: "binary"; operator: string }
  | { kind: "unary"; operator: string }
  | { kind: "call"; name: "Vec2" | "Vec3"; arguments: number }
  | { kind: "call-member"; name: string; arguments: number }
  | { kind: "has-own-property" }
  | { kind: "new-date" }
  | { kind: "audio-time" | "audio-sum" }
  | { kind: "jump"; target: number }
  | { kind: "jump-if-false"; target: number }
  | { kind: "return" };

export type BoundedScriptFunction = {
  name: string;
  parameters: string[];
  locals: string[];
  code: ScriptOpcode[];
};

export type BoundedScriptModule = {
  initialState: Record<string, unknown>;
  functions: Record<string, BoundedScriptFunction>;
  opcodeCount: number;
  hostCapabilities: {
    audioBufferResolutions: Array<16 | 32 | 64>;
    weMathBindings: string[];
    writableThisLayerMembers: Array<"origin" | "position">;
    sceneAudioActions: boolean;
    sceneLayerVisibilityWrites: boolean;
  };
};

export type ScriptVmHostMutation =
  | { target: "thisLayer"; property: "origin" | "position"; value: unknown }
  | { target: "sceneLayer"; nodeId: string; layerName: string; property: "visible"; value: boolean };

export type ScriptVmHostAction = {
  kind: "toggle-scene-audio";
  nodeId: string;
  layerName: string;
};

export type ScriptVmAudioBuffer = {
  average: readonly number[];
  left: readonly number[];
  right: readonly number[];
};

export type ScriptVmContext = {
  canvasSize?: readonly [number, number];
  value?: unknown;
  runtimeSeconds: number;
  frameTimeSeconds: number;
  date: Date;
  scriptProperties: Readonly<Record<string, unknown>>;
  arguments?: Readonly<Record<string, unknown>>;
  thisLayer?: Readonly<Record<string, unknown>>;
  input?: Readonly<Record<string, unknown>>;
  shared?: Record<string, unknown>;
  thisScene?: Readonly<Record<string, unknown>>;
  audioBuffers?: Readonly<Record<string, ScriptVmAudioBuffer>>;
  media?: Readonly<Record<string, unknown>>;
};

export type ScriptVmTrace = {
  exportName: string;
  operations: number;
  transitions: number;
  stateWrites: number;
  hostWrites: number;
  hostActions: number;
  returned: boolean;
};

export type ScriptVmResult = { value: unknown; trace: ScriptVmTrace; hostMutations: ScriptVmHostMutation[]; hostActions: ScriptVmHostAction[] };

export type CompileBoundedScriptOptions = {
  writableThisLayerMembers?: readonly ("origin" | "position")[];
  writableScriptProperties?: readonly string[];
  allowSceneAudioActions?: boolean;
  allowAudioTiming?: boolean;
  allowSceneLayerVisibilityWrites?: boolean;
  /** Mac accepts literal vectors and aliases of earlier bounded module state; no host initializers. */
  allowVectorInitializers?: boolean;
};

const MAX_SOURCE_LENGTH = 65_536;
const MAX_AST_DEPTH = 32;
const MAX_AST_NODES = 2_048;
const MAX_OPCODES = 4_096;
const MAX_OPERATIONS = 4_096;
const MAX_TRANSITIONS = 256;
const MAX_STATE_KEYS = 64;
const MAX_STATE_WRITES = 256;
const MAX_ARRAY_LENGTH = 128;
const MAX_STRING_LENGTH = 8_192;
const MAX_ABSOLUTE_NUMBER = 1_000_000;
const FORBIDDEN_MEMBERS = new Set(["__proto__", "prototype", "constructor"]);
const HOST_NAMES = new Set(["engine", "scriptProperties", "Math", "thisLayer", "input", "shared", "thisScene"]);
const BINARY = new Set(["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!=", "===", "!==", "&&", "||"]);
const UNARY = new Set(["!", "+", "-", "typeof"]);
const ASSIGNMENT = new Set(["=", "+=", "-=", "*=", "/="]);
const DATE_METHODS = new Set(["getSeconds", "getMinutes", "getHours", "getDay", "getDate", "getMonth", "getFullYear", "getTime"]);
const STRING_METHODS = new Set(["slice", "substring", "split", "padStart", "padEnd", "toUpperCase", "toLowerCase", "trim", "toString"]);
const ARRAY_METHODS = new Set(["join", "slice"]);
const VECTOR_METHODS = new Set(["add", "subtract", "multiply"]);
const MATH_METHODS = new Set(["abs", "min", "max", "floor", "ceil", "round", "sin", "cos", "tan", "pow", "sqrt"]);
const LAYER_HANDLE_READ_MEMBERS = new Set([
  "name", "type", "index", "visible", "exists",
  "origin", "position", "angles", "rotation", "scale",
  "alpha", "opacity", "color", "brightness",
]);

class VmFault extends Error {}

const ast = (value: unknown): AstNode => {
  if (!value || typeof value !== "object" || typeof (value as AstNode).type !== "string") throw new VmFault("invalid AST node");
  return value as AstNode;
};

function staticMemberName(node: AstNode) {
  const property = ast(node.property);
  if (!node.computed && property.type === "Identifier") return String(property.name);
  if (node.computed && property.type === "Literal") return String(property.value);
  return undefined;
}

function cloneValue(value: unknown, depth = 0): unknown {
  if (depth > 4) throw new VmFault("value nesting limit exceeded");
  if (value === null || value === undefined || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) > MAX_ABSOLUTE_NUMBER) throw new VmFault("number is outside the VM limit");
    return value;
  }
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) throw new VmFault("string is outside the VM limit");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH) throw new VmFault("array is outside the VM limit");
    return value.map((item) => cloneValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const marker = value as { __vmKind?: unknown; value?: unknown };
    if (marker.__vmKind === "date" && marker.value instanceof Date) return { __vmKind: "date", value: new Date(marker.value.getTime()) };
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_STATE_KEYS) throw new VmFault("record is outside the VM limit");
    const result = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of entries) {
      if (FORBIDDEN_MEMBERS.has(key)) throw new VmFault(`member ${key} is forbidden`);
      result[key] = cloneValue(item, depth + 1);
    }
    return result;
  }
  throw new VmFault("unsupported VM value");
}

function staticInitializer(value: unknown): unknown {
  if (!value) return undefined;
  const node = ast(value);
  if (node.type === "Literal") return cloneValue(node.value);
  if (node.type === "ArrayExpression") return (node.elements as unknown[]).map(staticInitializer);
  if (node.type === "UnaryExpression" && ["+", "-"].includes(String(node.operator))) {
    const inner = staticInitializer(node.argument);
    if (typeof inner !== "number") throw new VmFault("module initializer must be static");
    return node.operator === "-" ? -inner : inner;
  }
  throw new VmFault("module initializer must be a literal or bounded array");
}

function staticModuleInitializer(value: unknown, allowVectorInitializers = false, previousState: Readonly<Record<string, unknown>> = {}): unknown {
  if (!value) return undefined;
  const node = ast(value);
  if (allowVectorInitializers && node.type === "Identifier" && Object.hasOwn(previousState, node.name)) return cloneValue(previousState[node.name]);
  if (allowVectorInitializers && node.type === "BinaryExpression" && ["+", "-", "*", "/"].includes(node.operator)) {
    const left = staticModuleInitializer(node.left, true, previousState);
    const right = staticModuleInitializer(node.right, true, previousState);
    if (typeof left !== "number" || typeof right !== "number") throw new VmFault("static arithmetic requires numbers");
    const result = node.operator === "+" ? left + right : node.operator === "-" ? left - right : node.operator === "*" ? left * right : left / right;
    if (!Number.isFinite(result)) throw new VmFault("static arithmetic must be finite");
    return result;
  }
  if (allowVectorInitializers && node.type === "NewExpression") {
    const callee = ast(node.callee);
    if (callee.type !== "Identifier" || !["Vec2", "Vec3"].includes(callee.name)) throw new VmFault("only literal Vec2/Vec3 module initializers are allowed");
    const count = callee.name === "Vec2" ? 2 : 3;
    const values = node.arguments.map(staticInitializer);
    if (values.length > count || !values.every((item: unknown) => typeof item === "number" && Number.isFinite(item))) throw new VmFault("vector initializer requires finite literal components");
    return cloneValue(Array.from({ length: count }, (_, index) => values.length === 1 ? values[0] : values[index] ?? 0));
  }
  if (node.type === "CallExpression" && Array.isArray(node.arguments) && node.arguments.length === 1) {
    const callee = ast(node.callee);
    const argument = ast(node.arguments[0]);
    const calleeObject = callee.type === "MemberExpression" ? ast(callee.object) : undefined;
    const argumentObject = argument.type === "MemberExpression" ? ast(argument.object) : undefined;
    const resolutionName = argument.type === "MemberExpression" ? staticMemberName(argument) : undefined;
    const literalResolution = allowVectorInitializers && (argument.type === "Literal" || argument.type === "Identifier")
      ? staticModuleInitializer(argument, true, previousState) : undefined;
    const resolution = literalResolution === 16 || literalResolution === 32 || literalResolution === 64 ? literalResolution : resolutionName === "AUDIO_RESOLUTION_16" ? 16
      : resolutionName === "AUDIO_RESOLUTION_32" ? 32
        : resolutionName === "AUDIO_RESOLUTION_64" ? 64
          : undefined;
    if (callee.type === "MemberExpression" && staticMemberName(callee) === "registerAudioBuffers"
      && calleeObject?.type === "Identifier" && calleeObject.name === "engine"
      && (literalResolution !== undefined || (argumentObject?.type === "Identifier" && argumentObject.name === "engine")) && resolution) {
      return { __vmKind: "audio-buffer", resolution };
    }
  }
  return staticInitializer(value);
}

function collectLocals(statementValue: unknown, result = new Set<string>()) {
  const statement = ast(statementValue);
  if (statement.type === "VariableDeclaration") {
    for (const declarationValue of statement.declarations as unknown[]) {
      const declaration = ast(declarationValue);
      const identifier = ast(declaration.id);
      if (identifier.type !== "Identifier") throw new VmFault("destructuring is not supported");
      result.add(String(identifier.name));
    }
  } else if (statement.type === "BlockStatement") {
    for (const child of statement.body as unknown[]) collectLocals(child, result);
  } else if (statement.type === "IfStatement") {
    collectLocals(statement.consequent, result);
    if (statement.alternate) collectLocals(statement.alternate, result);
  }
  return result;
}

/** Lower a local pure helper to an expression. The helper may only read
 * its parameters, never the caller's locals or host. Calls, loops and
 * assignments are excluded, so expansion cannot recurse or mutate state. */
function inlineHelperResult(declaration: AstNode, parameters: Map<string, string>): AstNode {
  const translate = (value: unknown, depth: number): AstNode => {
    if (depth > MAX_AST_DEPTH) throw new VmFault("helper depth exceeded");
    const node = ast(value);
    const child = (item: unknown) => translate(item, depth + 1);
    switch (node.type) {
      case "BlockStatement":
        if (node.body.length === 1) return child(node.body[0]);
        break;
      case "ReturnStatement": return child(node.argument);
      case "IfStatement":
      case "ConditionalExpression":
        if (node.alternate) return { type: "ConditionalExpression", test: child(node.test),
          consequent: child(node.consequent), alternate: child(node.alternate) };
        break;
      case "Literal": return node;
      case "Identifier":
        if (parameters.has(node.name)) return { type: "Identifier", name: parameters.get(node.name) };
        break;
      case "LogicalExpression":
      case "BinaryExpression":
        return { type: node.type, operator: node.operator, left: child(node.left), right: child(node.right) };
      case "UnaryExpression":
        return { type: node.type, operator: node.operator, argument: child(node.argument) };
    }
    throw new VmFault(`unsupported local helper expression ${node.type}`);
  };
  return translate(declaration.body, 0);
}

function compileFunction(
  nodeValue: unknown,
  helpers: ReadonlyMap<string, AstNode>,
  moduleNames: ReadonlySet<string>,
  hostNames: ReadonlySet<string>,
  writableThisLayerMembers: ReadonlySet<string>,
  writableScriptProperties: ReadonlySet<string>,
  allowSceneLayerVisibilityWrites: boolean,
  allowAudioTiming: boolean,
  budget: { nodes: number },
): BoundedScriptFunction {
  const declaration = ast(nodeValue);
  const identifier = ast(declaration.id);
  if (identifier.type !== "Identifier") throw new VmFault("anonymous exports are not supported");
  const parameters = (declaration.params as unknown[]).map((parameter) => {
    const item = ast(parameter);
    if (item.type !== "Identifier") throw new VmFault("destructured parameters are not supported");
    return String(item.name);
  });
  if (parameters.length > 4) throw new VmFault("function parameter limit exceeded");
  const body = ast(declaration.body);
  if (body.type !== "BlockStatement") throw new VmFault("function body is invalid");
  const localNames = collectLocals(body);
  parameters.forEach((name) => localNames.add(name));
  const code: ScriptOpcode[] = [];
  const emit = (opcode: ScriptOpcode) => {
    if (code.length >= MAX_OPCODES) throw new VmFault("opcode budget exceeded");
    code.push(opcode);
    return code.length - 1;
  };
  const visit = (depth: number) => {
    budget.nodes += 1;
    if (depth > MAX_AST_DEPTH || budget.nodes > MAX_AST_NODES) throw new VmFault("AST budget exceeded");
  };
  const scopeFor = (name: string): Scope => {
    if (localNames.has(name) || name === "value") return "local";
    if (moduleNames.has(name)) return "module";
    if (hostNames.has(name)) return "host";
    throw new VmFault(`identifier ${name} is not available`);
  };
  const expression = (value: unknown, depth: number): void => {
    visit(depth);
    const item = ast(value);
    if (item.type === "Literal") { emit({ kind: "push", value: cloneValue(item.value) }); return; }
    // An explicit undefined is a common guard for optional script properties.
    // A declared variable with this name still wins over the built-in value.
    if (item.type === "Identifier" && item.name === "undefined" && !localNames.has(item.name)
      && !moduleNames.has(item.name) && !hostNames.has(item.name) && !helpers.has(item.name)) {
      emit({ kind: "push", value: undefined });
      return;
    }
    if (item.type === "Identifier") { emit({ kind: "load", scope: scopeFor(String(item.name)), name: String(item.name) }); return; }
    if (item.type === "ArrayExpression") {
      if (item.elements.length > MAX_ARRAY_LENGTH) throw new VmFault("array literal limit exceeded");
      item.elements.forEach((child: unknown) => expression(child, depth + 1));
      emit({ kind: "array", length: item.elements.length });
      return;
    }
    if (item.type === "BinaryExpression" || item.type === "LogicalExpression") {
      if (!BINARY.has(String(item.operator))) throw new VmFault(`operator ${String(item.operator)} is not allowed`);
      expression(item.left, depth + 1); expression(item.right, depth + 1);
      emit({ kind: "binary", operator: String(item.operator) });
      return;
    }
    if (item.type === "UnaryExpression") {
      if (!UNARY.has(String(item.operator))) throw new VmFault(`operator ${String(item.operator)} is not allowed`);
      expression(item.argument, depth + 1);
      emit({ kind: "unary", operator: String(item.operator) });
      return;
    }
    if (item.type === "ConditionalExpression") {
      expression(item.test, depth + 1);
      const whenFalse = emit({ kind: "jump-if-false", target: -1 });
      expression(item.consequent, depth + 1);
      const end = emit({ kind: "jump", target: -1 });
      (code[whenFalse] as { target: number }).target = code.length;
      expression(item.alternate, depth + 1);
      (code[end] as { target: number }).target = code.length;
      return;
    }
    if (item.type === "MemberExpression") {
      const name = staticMemberName(item);
      if (name && FORBIDDEN_MEMBERS.has(name)) throw new VmFault(`member ${name} is forbidden`);
      expression(item.object, depth + 1);
      if (name === undefined) expression(item.property, depth + 1);
      emit({ kind: "member", name, computed: name === undefined });
      return;
    }
    if (item.type === "CallExpression") {
      if (!Array.isArray(item.arguments) || item.arguments.length > 8) throw new VmFault("call argument limit exceeded");
      const callee = ast(item.callee);
      if (callee.type === "Identifier") {
        const helper = helpers.get(callee.name);
        if (helper && !localNames.has(callee.name) && !hostNames.has(callee.name)) {
          if (helper.async || helper.generator || item.arguments.length !== helper.params.length || helper.params.length > 4) {
            throw new VmFault("unsupported local helper signature");
          }
          const bindings = new Map<string, string>();
          for (const [index, param] of helper.params.entries()) {
            if (param.type !== "Identifier") throw new VmFault("unsupported local helper parameter");
            // Snapshot each argument once. ':' cannot occur in a JS identifier.
            expression(item.arguments[index], depth + 1);
            const name = `helper:${code.length}`;
            localNames.add(name);
            emit({ kind: "store", scope: "local", name, operator: "=" });
            bindings.set(param.name, name);
          }
          expression(inlineHelperResult(helper, bindings), depth + 1);
          return;
        }
        if (callee.name !== "Vec2" && callee.name !== "Vec3") throw new VmFault(`call ${String(callee.name)} is not allowed`);
        item.arguments.forEach((argument: unknown) => expression(argument, depth + 1));
        emit({ kind: "call", name: callee.name, arguments: item.arguments.length });
        return;
      }
      if (callee.type !== "MemberExpression") throw new VmFault("call target is not allowed");
      const name = staticMemberName(callee);
      if (!name || FORBIDDEN_MEMBERS.has(name)) throw new VmFault("dynamic method calls are not allowed");
      if (allowAudioTiming && name === "now" && callee.object.type === "Identifier" && callee.object.name === "Date"
        && !localNames.has("Date") && !moduleNames.has("Date") && !helpers.has("Date") && !hostNames.has("Date")
        && item.arguments.length === 0) {
        emit({ kind: "audio-time" });
        return;
      }
      if (allowAudioTiming && name === "reduce") {
        // Recognize only the pure sum. Never call, store or interpret user callbacks.
        const fn = item.arguments[0];
        const [a, b] = fn?.params ?? [];
        const body = fn?.body;
        if (item.arguments.length !== 1 || fn?.type !== "ArrowFunctionExpression" || fn.async || fn.params.length !== 2
          || a.type !== "Identifier" || b.type !== "Identifier" || a.name === b.name
          || body.type !== "BinaryExpression" || body.operator !== "+"
          || body.left.type !== "Identifier" || body.left.name !== a.name
          || body.right.type !== "Identifier" || body.right.name !== b.name) throw new VmFault("unsupported audio reduction");
        expression(callee.object, depth + 1);
        emit({ kind: "audio-sum" });
        return;
      }
      if (name === "hasOwnProperty") {
        if (item.arguments.length !== 1) throw new VmFault("hasOwnProperty requires exactly one key");
        expression(callee.object, depth + 1);
        expression(item.arguments[0], depth + 1);
        emit({ kind: "has-own-property" });
        return;
      }
      expression(callee.object, depth + 1);
      item.arguments.forEach((argument: unknown) => expression(argument, depth + 1));
      emit({ kind: "call-member", name, arguments: item.arguments.length });
      return;
    }
    if (item.type === "NewExpression") {
      const callee = ast(item.callee);
      if (callee.type === "Identifier" && callee.name === "Date" && item.arguments.length === 0) {
        emit({ kind: "new-date" });
        return;
      }
      if (callee.type === "Identifier" && (callee.name === "Vec2" || callee.name === "Vec3") && item.arguments.length <= 4) {
        item.arguments.forEach((argument: unknown) => expression(argument, depth + 1));
        emit({ kind: "call", name: callee.name, arguments: item.arguments.length });
        return;
      }
      throw new VmFault("only bounded Date, Vec2, and Vec3 constructors are allowed");
    }
    throw new VmFault(`expression ${item.type} is not supported`);
  };
  const statement = (value: unknown, depth: number): void => {
    visit(depth);
    const item = ast(value);
    if (item.type === "BlockStatement") { item.body.forEach((child: unknown) => statement(child, depth + 1)); return; }
    if (item.type === "VariableDeclaration") {
      for (const declarationValue of item.declarations as unknown[]) {
        const declaration = ast(declarationValue);
        const name = String(ast(declaration.id).name);
        if (declaration.init) expression(declaration.init, depth + 1); else emit({ kind: "push", value: undefined });
        emit({ kind: "store", scope: "local", name, operator: "=" });
      }
      return;
    }
    if (item.type === "ExpressionStatement") {
      const assignment = ast(item.expression);
      if (assignment.type !== "AssignmentExpression" || !ASSIGNMENT.has(String(assignment.operator))) throw new VmFault("only assignment expression statements are allowed");
      const target = ast(assignment.left);
      expression(assignment.right, depth + 1);
      if (target.type === "Identifier") {
        const scope = scopeFor(String(target.name));
        if (scope === "host") throw new VmFault("host values are read-only");
        emit({ kind: "store", scope, name: String(target.name), operator: String(assignment.operator) });
        return;
      }
      if (target.type === "MemberExpression" && ast(target.object).type === "Identifier" && ast(target.object).name === "value") {
        const name = staticMemberName(target);
        if (!name || !["x", "y", "z", "w"].includes(name)) throw new VmFault("only value vector components are writable");
        emit({ kind: "store-value-member", name: name as "x" | "y" | "z" | "w", operator: String(assignment.operator) });
        return;
      }
      if (target.type === "MemberExpression" && ast(target.object).type === "Identifier" && ast(target.object).name === "shared") {
        const name = staticMemberName(target);
        if (!name || FORBIDDEN_MEMBERS.has(name)) throw new VmFault("only static shared fields are writable");
        emit({ kind: "store-shared-member", name, operator: String(assignment.operator) });
        return;
      }
      if (target.type === "MemberExpression" && ast(target.object).type === "Identifier" && ast(target.object).name === "thisLayer") {
        const name = staticMemberName(target);
        if (!name || !writableThisLayerMembers.has(name) || (name !== "origin" && name !== "position")) throw new VmFault("thisLayer assignment is outside the owned binding whitelist");
        emit({ kind: "store-this-layer-member", name, operator: String(assignment.operator) });
        return;
      }
      if (target.type === "MemberExpression" && ast(target.object).type === "Identifier" && ast(target.object).name === "scriptProperties") {
        const name = staticMemberName(target);
        if (!name || FORBIDDEN_MEMBERS.has(name) || !writableScriptProperties.has(name)) throw new VmFault("scriptProperties assignment is outside the owned binding whitelist");
        emit({ kind: "store-script-property", name, operator: String(assignment.operator) });
        return;
      }
      if (allowSceneLayerVisibilityWrites && target.type === "MemberExpression" && isSceneLayerVisibilityWrite(target, assignment, hostNames)) {
        const call = ast(target.object);
        const selectorNode = ast(call.arguments[0]);
        const selector = selectorNode.value;
        emit({ kind: "store-scene-layer-member", selector, name: "visible", operator: "=" });
        return;
      }
      throw new VmFault("assignment target is not allowed");
    }
    if (item.type === "IfStatement") {
      expression(item.test, depth + 1);
      const whenFalse = emit({ kind: "jump-if-false", target: -1 });
      statement(item.consequent, depth + 1);
      if (item.alternate) {
        const end = emit({ kind: "jump", target: -1 });
        (code[whenFalse] as { target: number }).target = code.length;
        statement(item.alternate, depth + 1);
        (code[end] as { target: number }).target = code.length;
      } else (code[whenFalse] as { target: number }).target = code.length;
      return;
    }
    if (item.type === "ReturnStatement") {
      if (item.argument) expression(item.argument, depth + 1); else emit({ kind: "push", value: undefined });
      emit({ kind: "return" });
      return;
    }
    if (item.type === "EmptyStatement") return;
    throw new VmFault(`statement ${item.type} is not supported`);
  };
  body.body.forEach((child: unknown) => statement(child, 0));
  if (code.at(-1)?.kind !== "return") { emit({ kind: "load", scope: "local", name: "value" }); emit({ kind: "return" }); }
  return { name: String(identifier.name), parameters, locals: [...localNames], code };
}

function isSceneLayerVisibilityWrite(target: AstNode, assignment: AstNode, hostNames: ReadonlySet<string>) {
  if (!hostNames.has("thisScene") || assignment.operator !== "=" || staticMemberName(target) !== "visible") return false;
  const call = ast(target.object);
  if (call.type !== "CallExpression" || call.arguments.length !== 1) return false;
  const callee = ast(call.callee);
  if (callee.type !== "MemberExpression" || staticMemberName(callee) !== "getLayer") return false;
  const owner = ast(callee.object);
  if (owner.type !== "Identifier" || owner.name !== "thisScene") return false;
  const selector = ast(call.arguments[0]);
  return selector.type === "Literal"
    && ((typeof selector.value === "string" && selector.value.length <= 512)
      || (typeof selector.value === "number" && Number.isInteger(selector.value) && selector.value >= 0));
}

export function compileBoundedScriptModule(source: string, options: CompileBoundedScriptOptions = {}): { module?: BoundedScriptModule; reason?: string } {
  try {
    if (source.length === 0 || source.length > MAX_SOURCE_LENGTH) throw new VmFault("source length is outside the VM limit");
    const root = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as AstNode;
    const initialState: Record<string, unknown> = Object.create(null);
    const declarations: AstNode[] = [];
    const helpers = new Map<string, AstNode>();
    const hostNames = new Set(HOST_NAMES);
    const writableThisLayerMembers = new Set(options.writableThisLayerMembers ?? []);
    const writableScriptProperties = new Set((options.writableScriptProperties ?? []).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && !FORBIDDEN_MEMBERS.has(name)).slice(0, 16));
    const weMathBindings: string[] = [];
    for (const statementValue of root.body as unknown[]) {
      const statement = ast(statementValue);
      if (statement.type === "ImportDeclaration") {
        const sourceName = typeof statement.source?.value === "string" ? statement.source.value : "";
        const specifiers = Array.isArray(statement.specifiers) ? statement.specifiers.map(ast) : [];
        const namespace = specifiers.length === 1 && specifiers[0].type === "ImportNamespaceSpecifier" ? ast(specifiers[0].local) : undefined;
        if (sourceName !== "WEMath" || namespace?.type !== "Identifier") throw new VmFault(`module import ${sourceName || "unknown"} is not available`);
        const binding = String(namespace.name);
        if (weMathBindings.length >= 4) throw new VmFault("WEMath import limit exceeded");
        weMathBindings.push(binding);
        hostNames.add(binding);
        continue;
      }
      const declaration = statement.type === "ExportNamedDeclaration" && statement.declaration ? ast(statement.declaration) : statement;
      if (declaration.type === "FunctionDeclaration") {
        if (statement.type === "ExportNamedDeclaration") declarations.push(declaration);
        else helpers.set(declaration.id.name, declaration);
        continue;
      }
      if (declaration.type !== "VariableDeclaration" || statement.type === "ExportNamedDeclaration") continue;
      for (const itemValue of declaration.declarations as unknown[]) {
        const item = ast(itemValue);
        const identifier = ast(item.id);
        if (identifier.type !== "Identifier") throw new VmFault("destructured module state is not supported");
        if (Object.keys(initialState).length >= MAX_STATE_KEYS) throw new VmFault("module state key limit exceeded");
        initialState[String(identifier.name)] = staticModuleInitializer(item.init, options.allowVectorInitializers === true, initialState);
      }
    }
    const moduleNames = new Set(Object.keys(initialState));
    const budget = { nodes: 0 };
    const functions: Record<string, BoundedScriptFunction> = Object.create(null);
    for (const declaration of declarations) {
      const compiled = compileFunction(
        declaration,
        helpers,
        moduleNames,
        hostNames,
        writableThisLayerMembers,
        writableScriptProperties,
        options.allowSceneLayerVisibilityWrites === true,
        options.allowAudioTiming === true,
        budget,
      );
      functions[compiled.name] = compiled;
    }
    if (Object.keys(functions).length === 0) throw new VmFault("no exported handler was found");
    const opcodeCount = Object.values(functions).reduce((total, item) => total + item.code.length, 0);
    if (opcodeCount > MAX_OPCODES) throw new VmFault("module opcode budget exceeded");
    const audioBufferResolutions = [...new Set(Object.values(initialState).flatMap((value) => {
      if (!value || typeof value !== "object" || (value as Record<string, unknown>).__vmKind !== "audio-buffer") return [];
      const resolution = (value as Record<string, unknown>).resolution;
      return resolution === 16 || resolution === 32 || resolution === 64 ? [resolution] : [];
    }))].sort((left, right) => left - right) as Array<16 | 32 | 64>;
    return { module: { initialState, functions, opcodeCount, hostCapabilities: {
      audioBufferResolutions,
      weMathBindings: [...new Set(weMathBindings)],
      writableThisLayerMembers: [...writableThisLayerMembers] as Array<"origin" | "position">,
      sceneAudioActions: options.allowSceneAudioActions === true,
      sceneLayerVisibilityWrites: options.allowSceneLayerVisibilityWrites === true,
    } } };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

const finite = (value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_ABSOLUTE_NUMBER) throw new VmFault("numeric result is outside the VM limit");
  return value;
};

function combine(operator: string, left: unknown, right: unknown) {
  if (operator === "=") return cloneValue(right);
  if ((operator === "+" || operator === "+=") && (typeof left === "string" || typeof right === "string")) return cloneValue(String(left ?? "") + String(right ?? ""));
  if (operator === "+" || operator === "+=") return finite(finite(left) + finite(right));
  // Audio timers only need elapsed milliseconds. Keep absolute timestamps
  // opaque and use replay time so init, seeks and captures share one clock.
  if (operator === "-" && (left as any)?.__vmKind === "audio-time" && (right as any)?.__vmKind === "audio-time") {
    const elapsed = Math.round(finite((left as any).seconds) * 1000) - Math.round(finite((right as any).seconds) * 1000);
    return Math.max(-MAX_ABSOLUTE_NUMBER, Math.min(MAX_ABSOLUTE_NUMBER, elapsed));
  }
  if (operator === "-" || operator === "-=") return finite(finite(left) - finite(right));
  if (operator === "*" || operator === "*=") return finite(finite(left) * finite(right));
  if (operator === "/" || operator === "/=") return finite(finite(left) / finite(right));
  if (operator === "%") return finite(finite(left) % finite(right));
  if (operator === "<") return (left as any) < (right as any);
  if (operator === "<=") return (left as any) <= (right as any);
  if (operator === ">") return (left as any) > (right as any);
  if (operator === ">=") return (left as any) >= (right as any);
  if (operator === "&&") return left && right;
  if (operator === "||") return left || right;
  const handleIdentity = (value: unknown) => {
    if (!value || typeof value !== "object") return undefined;
    const handle = value as Record<string, unknown>;
    if (handle.__vmKind === "audio-buffer") return `audio-buffer:${String(handle.resolution)}`;
    if (handle.__vmKind === "audio-channel") return `audio-channel:${String(handle.resolution)}:${String(handle.channel)}`;
    if (handle.__vmKind === "layer-handle") return `layer:${String(handle.sceneGeneration)}:${String(handle.nodeId)}`;
    return undefined;
  };
  if (operator === "!=" || operator === "!==") {
    const leftHandle = handleIdentity(left); const rightHandle = handleIdentity(right);
    return leftHandle !== undefined || rightHandle !== undefined ? leftHandle !== rightHandle : left !== right;
  }
  if (operator === "==" || operator === "===") {
    const leftHandle = handleIdentity(left); const rightHandle = handleIdentity(right);
    return leftHandle !== undefined || rightHandle !== undefined ? leftHandle === rightHandle : left === right;
  }
  throw new VmFault(`operator ${operator} is not executable`);
}

function readMember(object: unknown, name: string, sceneGeneration?: number, audioBuffers?: Readonly<Record<string, ScriptVmAudioBuffer>>) {
  if (FORBIDDEN_MEMBERS.has(name)) throw new VmFault(`member ${name} is forbidden`);
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "layer-handle") {
    const handle = object as Record<string, unknown>;
    if (handle.sceneGeneration !== sceneGeneration) throw new VmFault("layer handle belongs to a stale scene generation");
    if (LAYER_HANDLE_READ_MEMBERS.has(name)) return cloneValue(handle[name]);
    return undefined;
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "audio-buffer") {
    const resolution = (object as Record<string, unknown>).resolution;
    if (resolution !== 16 && resolution !== 32 && resolution !== 64) throw new VmFault("audio buffer resolution is invalid");
    if (name !== "average" && name !== "left" && name !== "right") return undefined;
    return { __vmKind: "audio-channel", resolution, channel: name };
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "audio-channel") {
    const handle = object as Record<string, unknown>;
    const resolution = handle.resolution;
    const channel = handle.channel;
    if ((resolution !== 16 && resolution !== 32 && resolution !== 64)
      || (channel !== "average" && channel !== "left" && channel !== "right")) throw new VmFault("audio channel handle is invalid");
    if (name === "length") return resolution;
    const index = Number(name);
    if (!Number.isInteger(index) || index < 0 || index >= resolution) return undefined;
    return finite(audioBuffers?.[String(resolution)]?.[channel]?.[index] ?? 0);
  }
  if (Array.isArray(object)) {
    if (name === "length") return object.length;
    const component = ({ x: 0, y: 1, z: 2, w: 3 } as Record<string, number>)[name];
    if (component !== undefined) return component < object.length ? cloneValue(object[component]) : undefined;
    const index = Number(name);
    return Number.isInteger(index) && index >= 0 && index < object.length ? object[index] : undefined;
  }
  if (typeof object === "string") return name === "length" ? object.length : undefined;
  if (object && typeof object === "object" && Object.prototype.hasOwnProperty.call(object, name)) return cloneValue((object as Record<string, unknown>)[name]);
  return undefined;
}

function callMember(object: unknown, name: string, args: unknown[], actionContext?: {
  allowSceneAudioActions: boolean;
  sceneGeneration: number;
  hostActions: ScriptVmHostAction[];
}) {
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "wemath") {
    if (name === "smoothStep" && args.length === 3) {
      const [start, end, value] = args.map(finite);
      if (start === end) throw new VmFault("WEMath.smoothStep requires distinct bounds");
      const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
      return t * t * (3 - 2 * t);
    }
    if (name !== "mix" || args.length !== 3) throw new VmFault(`WEMath.${name} is not allowed`);
    const factor = finite(args[2]);
    if (typeof args[0] === "number" && typeof args[1] === "number") return finite(args[0] + (args[1] - args[0]) * factor);
    const left = args[0]; const right = args[1];
    if (Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.length >= 2 && left.length <= 4) {
      return cloneValue(left.map((value, index) => finite(value) + (finite(right[index]) - finite(value)) * factor));
    }
    throw new VmFault("WEMath.mix requires bounded matching numbers or vectors");
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "engine") {
    if (name !== "registerAudioBuffers" || args.length !== 1) throw new VmFault(`engine.${name} is not allowed`);
    const resolution = args[0];
    if (resolution !== 16 && resolution !== 32 && resolution !== 64) throw new VmFault("registerAudioBuffers requires a supported resolution");
    return { __vmKind: "audio-buffer", resolution };
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "layer-handle") {
    const handle = object as Record<string, unknown>;
    if (name !== "toggleAudio" || args.length !== 0) throw new VmFault(`layer.${name} is not allowed`);
    if (!actionContext?.allowSceneAudioActions) throw new VmFault("Scene audio actions are outside the Host capability whitelist");
    if (handle.sceneGeneration !== actionContext.sceneGeneration) throw new VmFault("layer handle belongs to a stale scene generation");
    if (handle.type !== "audio" || typeof handle.nodeId !== "string" || typeof handle.name !== "string" || handle.name.length === 0) {
      throw new VmFault("Scene audio action requires a named audio layer handle");
    }
    if (actionContext.hostActions.length >= 8) throw new VmFault("Scene audio action budget exceeded");
    actionContext.hostActions.push({ kind: "toggle-scene-audio", nodeId: handle.nodeId, layerName: handle.name });
    return true;
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "scene") {
    const scene = object as { layersByName?: Record<string, unknown>; layersByIndex?: unknown[]; layerCount?: number };
    if (name === "getLayerCount") {
      if (args.length !== 0) throw new VmFault("getLayerCount does not accept arguments");
      return finite(scene.layerCount ?? 0);
    }
    if (name !== "getLayer" || args.length !== 1) throw new VmFault(`thisScene.${name} is not allowed`);
    const selector = args[0];
    if (typeof selector === "number") return cloneValue(Number.isInteger(selector) && selector >= 0 ? scene.layersByIndex?.[selector] ?? null : null);
    if (typeof selector !== "string" || selector.length > 512) throw new VmFault("layer selector must be a bounded name or integer index");
    return cloneValue(scene.layersByName?.[selector] ?? null);
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "date") {
    if (!DATE_METHODS.has(name)) throw new VmFault(`Date.${name} is not allowed`);
    return finite((((object as Record<string, unknown>).value as Date)[name as keyof Date] as () => number).call((object as Record<string, unknown>).value));
  }
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "math") {
    if (!MATH_METHODS.has(name)) throw new VmFault(`Math.${name} is not allowed`);
    return finite((Math[name as keyof Math] as (...values: number[]) => number)(...args.map(finite)));
  }
  if (typeof object === "string" || typeof object === "number") {
    if (!STRING_METHODS.has(name)) throw new VmFault(`String.${name} is not allowed`);
    const text = String(object);
    if (name === "toString") return text;
    if (name === "slice") return cloneValue(text.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])));
    if (name === "substring") return cloneValue(text.substring(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])));
    if (name === "split") return cloneValue(text.split(String(args[0] ?? "")).slice(0, MAX_ARRAY_LENGTH));
    if (name === "padStart") return cloneValue(text.padStart(Math.min(MAX_STRING_LENGTH, Math.max(0, Number(args[0] ?? 0))), String(args[1] ?? " ")));
    if (name === "padEnd") return cloneValue(text.padEnd(Math.min(MAX_STRING_LENGTH, Math.max(0, Number(args[0] ?? 0))), String(args[1] ?? " ")));
    if (name === "toUpperCase") return cloneValue(text.toUpperCase());
    if (name === "toLowerCase") return cloneValue(text.toLowerCase());
    if (name === "trim") return text.trim();
  }
  if (Array.isArray(object)) {
    if (VECTOR_METHODS.has(name)) {
      const operand = args[0];
      if (name === "multiply") {
        if (typeof operand === "number") return cloneValue(object.map((value) => finite(value) * finite(operand)));
        if (Array.isArray(operand)) return cloneValue(object.map((value, index) => finite(value) * finite(operand[index] ?? 0)));
      }
      if (Array.isArray(operand) && (name === "add" || name === "subtract")) {
        return cloneValue(object.map((value, index) => name === "add" ? finite(value) + finite(operand[index] ?? 0) : finite(value) - finite(operand[index] ?? 0)));
      }
      throw new VmFault(`vector method ${name} requires a bounded vector or scalar`);
    }
    if (!ARRAY_METHODS.has(name)) throw new VmFault(`Array.${name} is not allowed`);
    if (name === "join") return cloneValue(object.join(String(args[0] ?? ",")));
    if (name === "slice") return cloneValue(object.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])));
  }
  throw new VmFault(`method ${name} is not callable`);
}

export function createBoundedModuleState(module: BoundedScriptModule) {
  return cloneValue(module.initialState) as Record<string, unknown>;
}

export function cloneBoundedModuleState(state: Readonly<Record<string, unknown>>) {
  return cloneValue(state) as Record<string, unknown>;
}

export function invokeBoundedScript(module: BoundedScriptModule, exportName: string, context: ScriptVmContext, moduleState: Record<string, unknown>): ScriptVmResult {
  const fn = module.functions[exportName];
  if (!fn) throw new VmFault(`export ${exportName} is unavailable`);
  const locals = new Map<string, unknown>();
  const stateDraft = cloneBoundedModuleState(moduleState);
  const sharedDraft = cloneValue(context.shared ?? {}) as Record<string, unknown>;
  const hostMutations: ScriptVmHostMutation[] = [];
  const hostActions: ScriptVmHostAction[] = [];
  fn.locals.forEach((name) => locals.set(name, undefined));
  locals.set("value", cloneValue(context.value));
  fn.parameters.forEach((name) => locals.set(name, cloneValue(name === "value" ? context.value : context.arguments?.[name])));
  const media = cloneValue(context.media ?? {}) as Record<string, unknown>;
  const hosts: Record<string, unknown> = {
    engine: Object.assign(Object.create(null), {
      __vmKind: "engine",
      canvasSize: context.canvasSize && [finite(context.canvasSize[0]), finite(context.canvasSize[1])],
      runtime: finite(context.runtimeSeconds),
      frametime: finite(context.frameTimeSeconds),
      timeOfDay: finite((context.date.getHours() * 3600 + context.date.getMinutes() * 60 + context.date.getSeconds() + context.date.getMilliseconds() / 1000) / 86_400),
      AUDIO_RESOLUTION_16: 16,
      AUDIO_RESOLUTION_32: 32,
      AUDIO_RESOLUTION_64: 64,
      nanoMusic: media,
      mediaPlaybackState: media,
    }),
    scriptProperties: cloneValue(context.scriptProperties),
    Math: { __vmKind: "math" },
    thisLayer: cloneValue(context.thisLayer ?? {}),
    input: cloneValue(context.input ?? {}),
    shared: sharedDraft,
    thisScene: cloneValue(context.thisScene ?? { __vmKind: "scene", layers: {} }),
  };
  for (const binding of module.hostCapabilities.weMathBindings) hosts[binding] = { __vmKind: "wemath" };
  const stack: unknown[] = [];
  const trace: ScriptVmTrace = { exportName, operations: 0, transitions: 0, stateWrites: 0, hostWrites: 0, hostActions: 0, returned: false };
  let pc = 0;
  const pop = () => {
    if (stack.length === 0) throw new VmFault("VM stack underflow");
    return stack.pop();
  };
  while (pc < fn.code.length) {
    if (++trace.operations > MAX_OPERATIONS) throw new VmFault("operation budget exceeded");
    const opcode = fn.code[pc++];
    if (opcode.kind === "push") stack.push(cloneValue(opcode.value));
    else if (opcode.kind === "load") stack.push(cloneValue(opcode.scope === "local" ? locals.get(opcode.name) : opcode.scope === "module" ? stateDraft[opcode.name] : hosts[opcode.name]));
    else if (opcode.kind === "store") {
      const right = pop();
      const current = opcode.scope === "local" ? locals.get(opcode.name) : stateDraft[opcode.name];
      const value = combine(opcode.operator, current, right);
      if (opcode.scope === "local") locals.set(opcode.name, value);
      else {
        if (++trace.stateWrites > MAX_STATE_WRITES) throw new VmFault("state write budget exceeded");
        stateDraft[opcode.name] = cloneValue(value);
      }
    } else if (opcode.kind === "store-shared-member") {
      if (++trace.stateWrites > MAX_STATE_WRITES) throw new VmFault("state write budget exceeded");
      if (!Object.prototype.hasOwnProperty.call(sharedDraft, opcode.name) && Object.keys(sharedDraft).length >= MAX_STATE_KEYS) throw new VmFault("shared state key limit exceeded");
      sharedDraft[opcode.name] = combine(opcode.operator, sharedDraft[opcode.name], pop());
    } else if (opcode.kind === "store-this-layer-member") {
      if (++trace.hostWrites > 16) throw new VmFault("host mutation budget exceeded");
      const layer = hosts.thisLayer as Record<string, unknown>;
      const value = cloneValue(combine(opcode.operator, layer[opcode.name], pop()));
      layer[opcode.name] = value;
      hostMutations.push({ target: "thisLayer", property: opcode.name, value });
    } else if (opcode.kind === "store-scene-layer-member") {
      if (!module.hostCapabilities.sceneLayerVisibilityWrites) throw new VmFault("Scene layer visibility writes are outside the Host capability whitelist");
      if (++trace.hostWrites > 16) throw new VmFault("host mutation budget exceeded");
      const scene = hosts.thisScene as {
        sceneGeneration?: unknown;
        layersByName?: Record<string, unknown>;
        layersByIndex?: unknown[];
      };
      const candidate = typeof opcode.selector === "number"
        ? scene.layersByIndex?.[opcode.selector]
        : scene.layersByName?.[opcode.selector];
      if (!candidate || typeof candidate !== "object") throw new VmFault("Scene layer visibility target does not exist");
      const handle = candidate as Record<string, unknown>;
      if (handle.__vmKind !== "layer-handle" || handle.sceneGeneration !== scene.sceneGeneration
        || typeof handle.nodeId !== "string" || typeof handle.name !== "string") {
        throw new VmFault("Scene layer visibility target is stale or invalid");
      }
      const value = pop();
      if (typeof value !== "boolean") throw new VmFault("Scene layer visibility requires a boolean value");
      handle.visible = value;
      hostMutations.push({
        target: "sceneLayer",
        nodeId: handle.nodeId,
        layerName: handle.name,
        property: "visible",
        value,
      });
    } else if (opcode.kind === "store-script-property") {
      if (++trace.hostWrites > 16) throw new VmFault("host mutation budget exceeded");
      const properties = hosts.scriptProperties as Record<string, unknown>;
      properties[opcode.name] = cloneValue(combine(opcode.operator, properties[opcode.name], pop()));
    } else if (opcode.kind === "array") stack.push(cloneValue(stack.splice(stack.length - opcode.length, opcode.length)));
    else if (opcode.kind === "member") {
      const name = opcode.computed ? String(pop()) : String(opcode.name);
      stack.push(readMember(pop(), name, Number((hosts.thisScene as Record<string, unknown>).sceneGeneration), context.audioBuffers));
    } else if (opcode.kind === "store-value-member") {
      const right = pop();
      const value = locals.get("value");
      if (!Array.isArray(value)) throw new VmFault("value is not a writable vector");
      const index = ({ x: 0, y: 1, z: 2, w: 3 } as const)[opcode.name];
      if (index >= value.length) throw new VmFault(`value.${opcode.name} is outside the vector`);
      value[index] = combine(opcode.operator, value[index], right);
    } else if (opcode.kind === "binary") { const right = pop(); const left = pop(); stack.push(combine(opcode.operator, left, right)); }
    else if (opcode.kind === "unary") {
      const value = pop();
      stack.push(opcode.operator === "!" ? !value : opcode.operator === "-" ? -finite(value) : opcode.operator === "+" ? finite(value) : typeof value);
    } else if (opcode.kind === "call") {
      const rawArgs = stack.splice(stack.length - opcode.arguments, opcode.arguments);
      const args = rawArgs.length === 1 && Array.isArray(rawArgs[0]) ? rawArgs[0].map(finite) : rawArgs.map(finite);
      const length = opcode.name === "Vec2" ? 2 : 3;
      stack.push(Array.from({ length }, (_, index) => args[index] ?? 0));
    } else if (opcode.kind === "call-member") {
      const args = stack.splice(stack.length - opcode.arguments, opcode.arguments);
      stack.push(callMember(pop(), opcode.name, args, {
        allowSceneAudioActions: module.hostCapabilities.sceneAudioActions,
        sceneGeneration: Number((hosts.thisScene as Record<string, unknown>).sceneGeneration),
        hostActions,
      }));
      trace.hostActions = hostActions.length;
    } else if (opcode.kind === "has-own-property") {
      const key = String(pop());
      const object = pop();
      stack.push(object !== null && typeof object === "object" && Object.prototype.hasOwnProperty.call(object, key));
    } else if (opcode.kind === "audio-time") {
      stack.push({ __vmKind: "audio-time", seconds: finite(context.runtimeSeconds) });
    } else if (opcode.kind === "audio-sum") {
      const channel = pop() as { __vmKind?: string };
      if (channel?.__vmKind !== "audio-channel") throw new VmFault("sum requires an audio channel");
      const length = finite(readMember(channel, "length"));
      let sum = 0;
      for (let i = 0; i < length; i++) sum += finite(readMember(channel, String(i), undefined, context.audioBuffers));
      stack.push(finite(sum));
    } else if (opcode.kind === "new-date") stack.push({ __vmKind: "date", value: new Date(context.date.getTime()) });
    else if (opcode.kind === "jump") {
      if (++trace.transitions > MAX_TRANSITIONS) throw new VmFault("transition budget exceeded");
      pc = opcode.target;
    } else if (opcode.kind === "jump-if-false") {
      if (++trace.transitions > MAX_TRANSITIONS) throw new VmFault("transition budget exceeded");
      if (!pop()) pc = opcode.target;
    } else if (opcode.kind === "return") {
      trace.returned = true;
      const value = cloneValue(pop());
      for (const key of Object.keys(moduleState)) delete moduleState[key];
      Object.assign(moduleState, stateDraft);
      if (context.shared) {
        for (const key of Object.keys(context.shared)) delete context.shared[key];
        Object.assign(context.shared, sharedDraft);
      }
      return {
        value,
        trace,
        hostMutations: cloneValue(hostMutations) as ScriptVmHostMutation[],
        hostActions: cloneValue(hostActions) as ScriptVmHostAction[],
      };
    }
  }
  const value = cloneValue(locals.get("value"));
  for (const key of Object.keys(moduleState)) delete moduleState[key];
  Object.assign(moduleState, stateDraft);
  if (context.shared) {
    for (const key of Object.keys(context.shared)) delete context.shared[key];
    Object.assign(context.shared, sharedDraft);
  }
  return {
    value,
    trace,
    hostMutations: cloneValue(hostMutations) as ScriptVmHostMutation[],
    hostActions: cloneValue(hostActions) as ScriptVmHostAction[],
  };
}
