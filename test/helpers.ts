export const form = (data: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
});

export const cookieOf = (res: Response) => res.headers.getSetCookie()[0]?.split(";")[0] ?? "";
