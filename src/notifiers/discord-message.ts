export function decorateMessageWithRoles(message: string, webhookRolePings: string[] | string | undefined): string {
  if (webhookRolePings === undefined || webhookRolePings === "") {
    return message;
  }

  if (Array.isArray(webhookRolePings) && webhookRolePings.length > 0) {
    return `${message} ${webhookRolePings
      .filter(Boolean)
      .map((webhookRolePing) => `<@&${webhookRolePing}>`)
      .join(" ")}`;
  } else if (webhookRolePings.toString()) {
    return `${message} <@&${webhookRolePings.toString()}>`;
  }
  return message;
}
