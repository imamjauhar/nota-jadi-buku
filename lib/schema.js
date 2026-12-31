// A small JSON Schema checker: just the parts this app uses, so the server needs no packages.

/** Returns a list of problems, empty when the value fits. */
export function problems(schema, value, path = "") {
  const at = path || "(root)";
  const types = [].concat(schema.type ?? []);
  if (types.length && !types.some((t) => isType(t, value))) return [`${at}: expected ${types.join(" or ")}`];
  if (value === null) return [];
  if (schema.enum && !schema.enum.includes(value)) return [`${at}: "${value}" is not one of ${schema.enum.join(", ")}`];
  if (Array.isArray(value)) {
    const list = value.flatMap((v, i) => problems(schema.items ?? {}, v, `${path}[${i}]`));
    if (schema.maxItems != null && value.length > schema.maxItems) list.push(`${at}: more than ${schema.maxItems} items`);
    return list;
  }
  if (typeof value === "object") {
    const props = schema.properties ?? {};
    const missing = (schema.required ?? []).filter((k) => !(k in value)).map((k) => `${path ? `${path}.` : ""}${k}: missing`);
    return missing.concat(
      Object.entries(value).flatMap(([k, v]) => (props[k] ? problems(props[k], v, path ? `${path}.${k}` : k) : [])),
    );
  }
  return [];
}

function isType(type, value) {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

/** Shorthand for an object whose fields are all required, the shape strict structured output wants. */
export const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const text = { type: "string" };
export const maybeText = { type: ["string", "null"] };
export const oneOf = (values) => ({ type: "string", enum: values });
export const listOf = (items) => ({ type: "array", items });
