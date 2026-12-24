/** Client-safe constants; do not import the database into client components. */
export const SERVICE_SCOPES = ["campaigns:read", "campaigns:write", "insights:read", "reels:write"] as const;
