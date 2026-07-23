import { parse } from "acorn";

type AstNode = { type: string; [key: string]: any };
type Scope = "local" | "module" | "host";

export type ScriptOpcode =
  | { kind: "push"; value: unknown }
  | { kind: "load"; scope: Scope; name: string }
  | { kind: "store"; scope: Exclude<Scope, "host">; name: string; operator: string }
  | { kind: "store-shared-member"; name: string; operator: string }
  | { kind: "array"; length: number }
  | { kind: "member"; name?: string; computed: boolean }
  | { kind: "store-value-member"; name: "x" | "y" | "z" | "w"; operator: string }
  | { kind: "binary"; operator: string }
  | { kind: "unary"; operator: string }
  | { kind: "call"; name: "Vec2" | "Vec3"; arguments: number }
  | { kind: "call-member"; name: string; arguments: number }
  | { kind: "new-date" }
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
};

export type ScriptVmContext = {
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
};

export type ScriptVmTrace = {
  exportName: string;
  operations: number;
  transitions: number;
  stateWrites: number;
  returned: boolean;
};

export type ScriptVmResult = { value: unknown; trace: ScriptVmTrace };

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

function compileFunction(nodeValue: unknown, moduleNames: ReadonlySet<string>, budget: { nodes: number }): BoundedScriptFunction {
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
    if (HOST_NAMES.has(name)) return "host";
    throw new VmFault(`identifier ${name} is not available`);
  };
  const expression = (value: unknown, depth: number): void => {
    visit(depth);
    const item = ast(value);
    if (item.type === "Literal") { emit({ kind: "push", value: cloneValue(item.value) }); return; }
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
        if (callee.name !== "Vec2" && callee.name !== "Vec3") throw new VmFault(`call ${String(callee.name)} is not allowed`);
        item.arguments.forEach((argument: unknown) => expression(argument, depth + 1));
        emit({ kind: "call", name: callee.name, arguments: item.arguments.length });
        return;
      }
      if (callee.type !== "MemberExpression") throw new VmFault("call target is not allowed");
      const name = staticMemberName(callee);
      if (!name || FORBIDDEN_MEMBERS.has(name)) throw new VmFault("dynamic method calls are not allowed");
      expression(callee.object, depth + 1);
      item.arguments.forEach((argument: unknown) => expression(argument, depth + 1));
      emit({ kind: "call-member", name, arguments: item.arguments.length });
      return;
    }
    if (item.type === "NewExpression") {
      const callee = ast(item.callee);
      if (callee.type !== "Identifier" || callee.name !== "Date" || item.arguments.length !== 0) throw new VmFault("only new Date() is allowed");
      emit({ kind: "new-date" });
      return;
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

export function compileBoundedScriptModule(source: string): { module?: BoundedScriptModule; reason?: string } {
  try {
    if (source.length === 0 || source.length > MAX_SOURCE_LENGTH) throw new VmFault("source length is outside the VM limit");
    const root = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as AstNode;
    const initialState: Record<string, unknown> = Object.create(null);
    const declarations: AstNode[] = [];
    for (const statementValue of root.body as unknown[]) {
      const statement = ast(statementValue);
      const declaration = statement.type === "ExportNamedDeclaration" && statement.declaration ? ast(statement.declaration) : statement;
      if (declaration.type === "FunctionDeclaration") {
        if (statement.type === "ExportNamedDeclaration") declarations.push(declaration);
        continue;
      }
      if (declaration.type !== "VariableDeclaration" || statement.type === "ExportNamedDeclaration") continue;
      for (const itemValue of declaration.declarations as unknown[]) {
        const item = ast(itemValue);
        const identifier = ast(item.id);
        if (identifier.type !== "Identifier") throw new VmFault("destructured module state is not supported");
        if (Object.keys(initialState).length >= MAX_STATE_KEYS) throw new VmFault("module state key limit exceeded");
        initialState[String(identifier.name)] = staticInitializer(item.init);
      }
    }
    const moduleNames = new Set(Object.keys(initialState));
    const budget = { nodes: 0 };
    const functions: Record<string, BoundedScriptFunction> = Object.create(null);
    for (const declaration of declarations) {
      const compiled = compileFunction(declaration, moduleNames, budget);
      functions[compiled.name] = compiled;
    }
    if (Object.keys(functions).length === 0) throw new VmFault("no exported handler was found");
    const opcodeCount = Object.values(functions).reduce((total, item) => total + item.code.length, 0);
    if (opcodeCount > MAX_OPCODES) throw new VmFault("module opcode budget exceeded");
    return { module: { initialState, functions, opcodeCount } };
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
  if (operator === "!=" || operator === "!==") return left !== right;
  if (operator === "==" || operator === "===") return left === right;
  throw new VmFault(`operator ${operator} is not executable`);
}

function readMember(object: unknown, name: string) {
  if (FORBIDDEN_MEMBERS.has(name)) throw new VmFault(`member ${name} is forbidden`);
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

function callMember(object: unknown, name: string, args: unknown[]) {
  if (object && typeof object === "object" && (object as Record<string, unknown>).__vmKind === "scene") {
    if (name !== "getLayer") throw new VmFault(`thisScene.${name} is not allowed`);
    const layerName = String(args[0] ?? "");
    if (layerName.length > 512) throw new VmFault("layer name is outside the VM limit");
    const layers = (object as { layers?: Record<string, unknown> }).layers ?? {};
    return cloneValue(layers[layerName] ?? null);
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
  fn.locals.forEach((name) => locals.set(name, undefined));
  locals.set("value", cloneValue(context.value));
  fn.parameters.forEach((name) => locals.set(name, cloneValue(name === "value" ? context.value : context.arguments?.[name])));
  const hosts: Record<string, unknown> = {
    engine: Object.assign(Object.create(null), { runtime: finite(context.runtimeSeconds), frametime: finite(context.frameTimeSeconds) }),
    scriptProperties: cloneValue(context.scriptProperties),
    Math: { __vmKind: "math" },
    thisLayer: cloneValue(context.thisLayer ?? {}),
    input: cloneValue(context.input ?? {}),
    shared: sharedDraft,
    thisScene: cloneValue(context.thisScene ?? { __vmKind: "scene", layers: {} }),
  };
  const stack: unknown[] = [];
  const trace: ScriptVmTrace = { exportName, operations: 0, transitions: 0, stateWrites: 0, returned: false };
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
    } else if (opcode.kind === "array") stack.push(cloneValue(stack.splice(stack.length - opcode.length, opcode.length)));
    else if (opcode.kind === "member") {
      const name = opcode.computed ? String(pop()) : String(opcode.name);
      stack.push(readMember(pop(), name));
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
      const args = stack.splice(stack.length - opcode.arguments, opcode.arguments).map(finite);
      const length = opcode.name === "Vec2" ? 2 : 3;
      stack.push(Array.from({ length }, (_, index) => args[index] ?? 0));
    } else if (opcode.kind === "call-member") {
      const args = stack.splice(stack.length - opcode.arguments, opcode.arguments);
      stack.push(callMember(pop(), opcode.name, args));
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
      return { value, trace };
    }
  }
  const value = cloneValue(locals.get("value"));
  for (const key of Object.keys(moduleState)) delete moduleState[key];
  Object.assign(moduleState, stateDraft);
  if (context.shared) {
    for (const key of Object.keys(context.shared)) delete context.shared[key];
    Object.assign(context.shared, sharedDraft);
  }
  return { value, trace };
}
