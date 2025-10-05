/*
 * JSON Schema to Mermaid Class Diagram Converter
 *
 * Converts any JSON Schema into a Mermaid class diagram, resolving $ref references.
 * Supports Draft 2020-12 ($defs) and earlier drafts (definitions).
 *
 * Usage:
 *   node index.js <input-schema.json> [output.mmd]
 * Example:
 *   node index.js openvn.dist.schema.json output.mmd
 *
 * Output can be visualized using the Mermaid live editor (https://mermaid.live/).
 * Original concept credit to FrankSoftware: https://jsitor.com/BBMYqTkZ3
 */

import { writeFile, readFileSync } from "fs";

const classList = {};

/**
 * Resolves $ref references in the schema, handling #/%24defs/... and #/$defs/... paths.
 * @param {object} schema - The JSON Schema object or subschema.
 * @param {object} rootSchema - The root schema for resolving relative $ref paths.
 * @param {Set} visited - Tracks visited $ref paths to prevent circular references.
 * @returns {object} - The resolved schema.
 */
function resolveRefs(schema, rootSchema, visited = new Set()) {
  if (!schema || typeof schema !== "object") {
    return schema;
  }

  if (Array.isArray(schema)) {
    return schema.map((item) => resolveRefs(item, rootSchema, visited));
  }

  if (schema.$ref) {
    const ref = schema.$ref.replace(/%24defs/g, "$defs");
    if (visited.has(ref)) {
      // Prevent circular reference loops
      return { type: "object", title: ref.split("/").pop() || "unknown" };
    }
    visited.add(ref);

    if (ref.startsWith("#/")) {
      const path = ref.slice(2).split("/");
      let target = rootSchema;
      for (const part of path) {
        // Handle array items and properties
        if (part === "items" && target?.type === "array") {
          target = target.items;
        } else {
          target = target?.[part];
        }
        if (!target) {
          console.warn(
            `Cannot resolve $ref: ${schema.$ref} at path ${path.join("/")}`
          );
          return { type: "object", title: path[path.length - 1] || "unknown" };
        }
      }
      // Recursively resolve any $ref in the target
      const resolved = resolveRefs({ ...target }, rootSchema, new Set(visited));
      // Ensure resolved schema has a type
      if (!resolved.type) {
        resolved.type = "object";
      }
      return resolved;
    } else {
      console.warn(`External $ref not supported: ${ref}`);
      return { type: "object", title: ref.split("/").pop() || "unknown" };
    }
  }

  const resolved = {};
  for (const [key, value] of Object.entries(schema)) {
    resolved[key] = resolveRefs(value, rootSchema, new Set(visited));
  }
  return resolved;
}

/**
 * Parses the schema to extract class information.
 * @param {object} schema - The JSON Schema object.
 */
function parseSchema(schema) {
  // Parse $defs or definitions first
  const defs = schema.$defs || schema.definitions || {};
  for (const [key, def] of Object.entries(defs)) {
    if (def.type === "object" && def.title) {
      parseObject(resolveRefs(def, schema), def.title);
    }
  }

  // Parse root schema if it's an object
  if (schema.type === "object" && schema.title) {
    parseObject(resolveRefs(schema, schema), schema.title);
  }
}

/**
 * Parses an object schema to extract class and attributes.
 * @param {object} s - The schema object.
 * @param {string} defaultName - Fallback name if title is undefined.
 */
function parseObject(s, defaultName) {
  if (!s.type || s.type !== "object") return; // Skip non-object schemas
  let name = s.title || defaultName;
  if (!name) return; // Skip schemas without a title

  let oClass = {
    name,
    attributes: [],
    dependencies: [],
  };

  for (const [propName, subschema] of Object.entries(s.properties || {})) {
    let info;
    if (subschema.type === "object" && subschema.title) {
      info = getObjectInfo(subschema);
      info.name = propName;
    } else if (subschema.type === "array") {
      info = getArrayInfo(subschema);
      info.name = propName;
    } else {
      info = getBasicInfo(subschema);
      info.name = propName;
    }

    oClass.attributes.push(info);
    if (!info.basic && info.type !== "unknown" && info.type !== name) {
      oClass.dependencies.push(info.type);
    }
  }

  // Avoid duplicate classes
  if (!classList[name]) {
    classList[name] = oClass;
  } else {
    // Merge attributes and dependencies
    classList[name].attributes = [
      ...new Set(
        [...classList[name].attributes, ...oClass.attributes].map((a) =>
          JSON.stringify(a)
        )
      ),
    ].map((a) => JSON.parse(a));
    classList[name].dependencies = [
      ...new Set([...classList[name].dependencies, ...oClass.dependencies]),
    ];
  }

  // Recursively parse nested objects with titles
  for (const subschema of Object.values(s.properties || {})) {
    if (subschema.type === "object" && subschema.title) {
      parseObject(subschema, subschema.title);
    } else if (subschema.type === "array") {
      parseArray(subschema);
    }
  }
}

/**
 * Parses an array schema.
 * @param {object} s - The array schema.
 */
function parseArray(s) {
  if (!s.items) return;
  const resolvedItems = resolveRefs(s.items, s);
  if (resolvedItems.type === "array") {
    parseArray(resolvedItems);
  } else if (resolvedItems.type === "object" && resolvedItems.title) {
    parseObject(resolvedItems, resolvedItems.title);
  }
}

/**
 * Gets info for an array schema.
 * @param {object} s - The array schema.
 * @returns {object} - The attribute info.
 */
function getArrayInfo(s) {
  if (!s.items) {
    return { type: "unknown", name: undefined, basic: true, depth: 1 };
  }
  const resolvedItems = resolveRefs(s.items, s);
  let ret;
  if (resolvedItems.type === "array") {
    ret = getArrayInfo(resolvedItems);
  } else if (resolvedItems.type === "object" && resolvedItems.title) {
    ret = getObjectInfo(resolvedItems);
  } else {
    ret = getBasicInfo(resolvedItems);
  }
  ret.depth = (ret.depth || 0) + 1;
  return ret;
}

/**
 * Gets info for an object schema.
 * @param {object} s - The object schema.
 * @returns {object} - The attribute info.
 */
function getObjectInfo(s) {
  let type = s.title || "unknown";
  return {
    type,
    name: undefined,
    basic: false,
    depth: 0,
  };
}

/**
 * Gets info for a basic (non-object/array) schema.
 * @param {object} s - The schema.
 * @returns {object} - The attribute info.
 */
function getBasicInfo(s) {
  let type = s.type || "unknown";
  let name = s.title;
  let description = s.description || "-";
  return {
    type,
    name,
    description,
    basic: true,
    depth: 0,
  };
}

/**
 * Generates the Mermaid class diagram.
 * @param {string} outputFile - The output file path.
 */
function generateClassDiagram(outputFile) {
  let text = "classDiagram\n";
  let deps = "";
  let nl = "";
  for (const [name, oClass] of Object.entries(classList)) {
    text += nl + `class ${name.replaceAll(" ", "_")} {\n`;
    nl = "";
    oClass.attributes.forEach((item) => {
      text += nl + `-${item.type.replaceAll(" ", "_")}`;
      for (let j = 0; j < (item.depth || 0); j++) {
        text += "[]";
      }
      text += ` ${item.name.replaceAll(" ", "_")}`;
      nl = "\n";
    });
    text += nl + "}";
    oClass.dependencies.forEach((item) => {
      if (item && item !== "unknown") {
        deps +=
          nl + `${name.replaceAll(" ", "_")} --> ${item.replaceAll(" ", "_")}`;
      }
    });
  }
  text += deps;

  writeFile(outputFile, text, (err) => {
    if (err) {
      console.error("Error writing to output file:", err);
    } else {
      console.log(`Mermaid class diagram written to ${outputFile}`);
    }
  });
}

/**
 * Main execution function.
 * @param {string[]} args - Command-line arguments.
 */
function main(args) {
  if (args.length < 1) {
    console.error("Usage: node index.js <input-schema.json> [output.mmd]");
    process.exit(1);
  }

  const inputFile = args[0];
  const outputFile = args[1] || "output.mmd";
  try {
    const schema = JSON.parse(readFileSync(inputFile, { encoding: "utf-8" }));
    console.log("Starting JSON Schema to Mermaid conversion");
    parseSchema(schema);
    generateClassDiagram(outputFile);
    console.log("Thank you for using JSON Schema to Mermaid converter!");
    console.log("Visualize the output at: https://mermaid.live/");
  } catch (err) {
    console.error("Error processing schema:", err.message);
    process.exit(1);
  }
}

main(process.argv.slice(2));

// Export for testing
export default {
  parseSchema,
  parseObject,
  parseArray,
  getArrayInfo,
  getObjectInfo,
  getBasicInfo,
  generateClassDiagram,
  resolveRefs,
};
