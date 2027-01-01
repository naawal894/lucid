import {
  Body,
  CanActivate,
  Controller,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  HttpCode,
  Injectable,
  Post,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { compare, hashSync } from "bcryptjs";
import { IsIn, IsString, Length } from "class-validator";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "./database";
import { sha256 } from "./domain/atlas";
import { Role } from "./domain/dive";

const secret = process.env.JWT_SECRET ?? "";
const ROLES: Role[] = ["iris", "echo", "keeper"];
const ttl = () => Number(process.env.ACCESS_TTL || 300);
let credentials: Map<string, string>;
export function loadCredentials() {
  if (secret.length < 32) throw new Error("JWT_SECRET needs 32 characters");
  credentials = new Map(
    ROLES.map((r) => {
      const p = process.env[`${r.toUpperCase()}_PASSWORD`];
      if (!p) throw new Error(`Configure ${r.toUpperCase()}_PASSWORD`);
      return [r, hashSync(p, 10)];
    }),
  );
}
export class Login {
  @IsIn(ROLES) name!: Role;
  @IsString() @Length(8, 120) password!: string;
}
type Session = { actor: Role; session: string };
export const Actor = createParamDecorator(
  (_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest().actor,
);
export const KeeperOnly = () => SetMetadata("keeper", true);

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  async canActivate(c: ExecutionContext) {
    const req = c.switchToHttp().getRequest<Request & Session>();
    let claims: jwt.JwtPayload;
    try {
      claims = jwt.verify(
        (req.headers.authorization ?? "").replace(/^Bearer /, ""),
        secret,
        { issuer: "lucid", audience: "console", algorithms: ["HS256"] },
      ) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException("Session expired or missing");
    }
    if (!(await sessionAlive(claims.sid)))
      throw new UnauthorizedException("Session was signed out");
    req.actor = claims.sub as Role;
    req.session = claims.sid;
    if (
      this.reflector.getAllAndOverride("keeper", [
        c.getHandler(),
        c.getClass(),
      ]) &&
      req.actor !== "keeper"
    )
      throw new ForbiddenException("Keeper only");
    return true;
  }
}
export const sessionAlive = async (sid: string) =>
  (
    await db.query(
      "SELECT 1 FROM session WHERE id = $1 AND NOT revoked AND expires_at > now()",
      [sid],
    )
  ).length > 0;
const access = (actor: string, sid: string) => ({
  role: actor,
  token: jwt.sign({ sid }, secret, {
    issuer: "lucid",
    audience: "console",
    subject: actor,
    expiresIn: ttl(),
  }),
  expiresIn: ttl(),
});
const renewal = (req: Request) =>
  /(?:^|; )lucid_renew=([a-f0-9]{64})/.exec(req.headers.cookie ?? "")?.[1];
const cookie = {
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/session",
  secure: process.env.SECURE_COOKIES === "yes",
};

@Controller()
export class AuthController {
  @Post("login")
  async login(@Body() input: Login, @Res({ passthrough: true }) res: Response) {
    if (!(await compare(input.password, credentials.get(input.name)!)))
      throw new UnauthorizedException("Wrong passphrase");
    const sid = randomUUID();
    const renew = randomBytes(32).toString("hex");
    await db.query(
      "INSERT INTO session (id, actor, secret_sha, expires_at) VALUES ($1,$2,$3, now() + interval '8 hours')",
      [sid, input.name, sha256(renew)],
    );
    res.cookie("lucid_renew", renew, { ...cookie, maxAge: 8 * 3600_000 });
    return access(input.name, sid);
  }
  @Post("session/renew")
  @HttpCode(200)
  async renew(@Req() req: Request) {
    const [s] = await db.query(
      "SELECT id, actor FROM session WHERE secret_sha = $1 AND NOT revoked AND expires_at > now()",
      [sha256(renewal(req) ?? "")],
    );
    if (!s) throw new UnauthorizedException("Sign in again");
    return access(s.actor, s.id);
  }
  /** Revokes the shared row, so every replica refuses the session at once. */
  @Post("session/end")
  @HttpCode(200)
  async end(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await db.query("UPDATE session SET revoked = true WHERE secret_sha = $1", [
      sha256(renewal(req) ?? ""),
    ]);
    res.clearCookie("lucid_renew", cookie);
    return { signedOut: true };
  }
}
