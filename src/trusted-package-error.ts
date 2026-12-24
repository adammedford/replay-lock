export type TrustedPackageDiagnosticCode =
  | "TRUSTED_PACKAGE_DEFINITION_INVALID"
  | "TRUSTED_PACKAGE_ID_DUPLICATE"
  | "TRUSTED_PACKAGE_VERSION_RANGE_INVALID";

export class TrustedPackageConfigurationError extends Error {
  constructor(
    readonly code: TrustedPackageDiagnosticCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "TrustedPackageConfigurationError";
  }
}
