export type Role = "student" | "mod" | "admin";

/** The signed-in user as route handlers see them. Never carries the student ID. */
export type SessionUser = {
  id: number;
  username: string;
  role: Role;
  admissionYear: number;
  mustChangePassword: boolean;
  createdAt: number;
  sessionId: number;
  /** The program code from the student ID, for the chat room. Null for an account with none (the seeded admin). The suffix itself is not kept. */
  programCode: string | null;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { user: SessionUser | null };
};
