{ lib, stdenv, stdenvNoCC, fetchurl, autoPatchelfHook, sources }:

let
  binary = sources.binaries.${stdenvNoCC.hostPlatform.system}
    or (throw "mendcode has no release binary for ${stdenvNoCC.hostPlatform.system}");
in
stdenvNoCC.mkDerivation {
  pname = "mendcode";
  inherit (sources) version;

  src = fetchurl {
    inherit (binary) url;
    sha256 = binary.sha256;
  };

  dontUnpack = true;
  # The release binary carries its program appended to it: stripping it would cut that off.
  dontStrip = true;
  # On Linux only the ELF interpreter and the C library path change; the appended program is left as it is.
  nativeBuildInputs = lib.optionals stdenvNoCC.hostPlatform.isLinux [ autoPatchelfHook ];
  buildInputs = lib.optionals stdenvNoCC.hostPlatform.isLinux [ stdenv.cc.cc.lib ];

  installPhase = ''
    runHook preInstall
    install -Dm755 "$src" "$out/bin/mendcode"
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    HOME="$TMPDIR" "$out/bin/mendcode" --version | grep -F "${sources.version}"
    runHook postInstallCheck
  '';

  meta = {
    description = sources.summary;
    homepage = sources.homepage;
    license = lib.licenses.asl20;
    mainProgram = "mendcode";
    platforms = builtins.attrNames sources.binaries;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
