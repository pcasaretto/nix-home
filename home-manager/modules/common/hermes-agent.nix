# Hermes Agent - self-improving AI agent by Nous Research
{inputs, ...}: {
  imports = [
    inputs.hermes-agent.homeManagerModules.default
  ];

  programs.hermes-agent.enable = true;
}
