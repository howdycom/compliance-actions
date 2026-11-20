run "has_expected_identity" {
  command = plan

  assert {
    condition     = output.identity == "application"
    error_message = "Identity assertion failed."
  }
}
