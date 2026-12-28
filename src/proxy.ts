import { NextResponse, type NextRequest } from "next/server";
import { isAuthorized } from "@/lib/appAccess";

/**
 * Acceso con contraseña a toda la app cuando está definida APP_PASSWORD. El navegador
 * muestra su propio cuadro de ingreso (usuario: cualquiera) y recuerda la clave.
 * /api/cron queda afuera: ya exige CRON_SECRET.
 */
export function proxy(request: NextRequest) {
  const password = process.env.APP_PASSWORD;
  if (!password) {
    return NextResponse.next();
  }
  if (isAuthorized(request.headers.get("authorization"), password)) {
    const response = NextResponse.next();
    response.headers.set("Vary", "Authorization");
    return response;
  }
  return new NextResponse("Ingresá la contraseña para ver TURBONOS.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="TURBONOS", charset="UTF-8"',
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|api/cron/).*)"],
};
