import { adminJson, type AdminGraphqlClient } from "./admin";
import { logError } from "./log.server";

export const CHANGE_LOG_TYPE = "$app:settings_change_log";

export type ChangeLogDetails = {
  setting: string;
  market?: string | null;
  oldValue: unknown;
  newValue: unknown;
  oldPresent?: boolean;
  newPresent?: boolean;
  status: "recorded" | "not_applied" | "expiry_run" | "expiry_incomplete";
  report?: {
    customersScanned: number;
    itemsRemoved: number;
    listsSkipped: number;
  };
};

export type ChangeLogEntry = {
  id: string;
  occurredAt: string;
  actor: string;
  summary: string;
  details: ChangeLogDetails | null;
};

const DEFINITION_QUERY = `#graphql
  query SettingsChangeLogDefinition($type: String!) {
    metaobjectDefinitionByType(type: $type) {
      id
    }
  }
`;

const CREATE_DEFINITION_MUTATION = `#graphql
  mutation EnsureSettingsChangeDefinition(
    $definition: MetaobjectDefinitionCreateInput!
  ) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const CREATE_MUTATION = `#graphql
  mutation CreateSettingsChange($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const LIST_QUERY = `#graphql
  query SettingsChangeLog($type: String!, $cursor: String) {
    metaobjects(type: $type, first: 50, after: $cursor, sortKey: "updated_at", reverse: true) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        fields {
          key
          value
        }
      }
    }
  }
`;

function fieldMap(
  fields: Array<{ key: string; value: string | null }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.value != null) out[field.key] = field.value;
  }
  return out;
}

// Definitions are created by ensure-on-use only. The current CLI does
// not process the TOML metaobject sections. Check, then create; TAKEN
// means another request created it first.
export type AdminRequest = <T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
) => Promise<T>;

export async function ensureChangeLogDefinition(
  admin: AdminGraphqlClient,
  request: AdminRequest = adminJson,
): Promise<void> {
  const existing = await request<{
    metaobjectDefinitionByType: { id: string } | null;
  }>(admin, DEFINITION_QUERY, { type: CHANGE_LOG_TYPE });
  if (existing.metaobjectDefinitionByType?.id) return;

  const created = await request<{
    metaobjectDefinitionCreate: {
      userErrors: Array<{ code?: string | null; message: string }>;
    };
  }>(admin, CREATE_DEFINITION_MUTATION, {
    definition: {
      type: CHANGE_LOG_TYPE,
      name: "Settings change",
      description: "Append-only settings change log entry",
      access: {
        admin: "MERCHANT_READ",
      },
      fieldDefinitions: [
        {
          key: "occurred_at",
          name: "Occurred at",
          type: "date_time",
          required: true,
        },
        {
          key: "actor",
          name: "Actor",
          type: "single_line_text_field",
          required: true,
        },
        {
          key: "summary",
          name: "Summary",
          type: "single_line_text_field",
          required: true,
        },
        {
          key: "details",
          name: "Details",
          type: "json",
        },
      ],
    },
  });

  const errors = created.metaobjectDefinitionCreate.userErrors;
  if (!errors.length) return;
  if (errors.every((error) => error.code === "TAKEN")) return;
  throw new Error(errors.map((error) => error.message).join("; "));
}

export async function appendChangeLog(
  admin: AdminGraphqlClient,
  entry: {
    actor: string;
    summary: string;
    details: ChangeLogDetails;
    occurredAt?: string;
  },
  request: AdminRequest = adminJson,
): Promise<void> {
  await ensureChangeLogDefinition(admin, request);
  const occurredAt = entry.occurredAt ?? new Date().toISOString();
  const result = await request<{
    metaobjectCreate: {
      userErrors: Array<{ message: string }>;
    };
  }>(admin, CREATE_MUTATION, {
    metaobject: {
      type: CHANGE_LOG_TYPE,
      fields: [
        { key: "occurred_at", value: occurredAt },
        { key: "actor", value: entry.actor },
        { key: "summary", value: entry.summary },
        { key: "details", value: JSON.stringify(entry.details) },
      ],
    },
  });
  if (result.metaobjectCreate.userErrors.length) {
    throw new Error(
      result.metaobjectCreate.userErrors.map((error) => error.message).join("; "),
    );
  }
}

export async function listChangeLog(
  admin: AdminGraphqlClient,
): Promise<ChangeLogEntry[]> {
  await ensureChangeLogDefinition(admin);
  const entries: ChangeLogEntry[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;
  while (hasNextPage) {
    const data: {
      metaobjects: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          fields: Array<{ key: string; value: string | null }>;
        }>;
      };
    } = await adminJson(admin, LIST_QUERY, {
      type: CHANGE_LOG_TYPE,
      cursor,
    });
    for (const node of data.metaobjects.nodes) {
      const fields = fieldMap(node.fields);
      let details: ChangeLogDetails | null = null;
      if (fields.details) {
        try {
          details = JSON.parse(fields.details) as ChangeLogDetails;
        } catch (error) {
          logError("settings_change_log_unreadable", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      entries.push({
        id: node.id,
        occurredAt: fields.occurred_at ?? "",
        actor: fields.actor ?? "",
        summary: fields.summary ?? "",
        details,
      });
    }
    hasNextPage = data.metaobjects.pageInfo.hasNextPage;
    cursor = data.metaobjects.pageInfo.endCursor;
  }
  return entries.sort((left, right) =>
    right.occurredAt.localeCompare(left.occurredAt),
  );
}
