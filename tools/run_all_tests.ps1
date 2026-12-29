# Run the whole test suite with one command.
#
#   powershell -ExecutionPolicy Bypass -File tools\run_all_tests.ps1
#
# Stops at the first failing step and exits non-zero.
#
# NOTE: this file is intentionally ASCII-only.
#   Windows PowerShell 5.1 reads .ps1 files as ANSI when there is no BOM.
#   Any non-ASCII text here would be mangled and break the parser.
#   (pwsh 7 assumes UTF-8, but we must support 5.1 too.)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PYTHONIOENCODING = "utf-8"

# Portable defaults: set CLAB_PYTHON / CLAB_NODE if they are not on PATH.
$py = $env:CLAB_PYTHON
if (-not $py) { $py = "python" }

$node = $env:CLAB_NODE
if (-not $node) { $node = "node" }

$failed = @()
$results = @()

function Step($name, $block) {
    Write-Host ""
    Write-Host ("=" * 60) -ForegroundColor DarkGray
    Write-Host "  $name" -ForegroundColor Cyan
    Write-Host ("=" * 60) -ForegroundColor DarkGray
    & $block
    if ($LASTEXITCODE -ne 0) {
        $script:failed += $name
        $script:results += [pscustomobject]@{ Step = $name; Result = "FAIL" }
        Write-Host "  [FAIL] $name" -ForegroundColor Red
    } else {
        $script:results += [pscustomobject]@{ Step = $name; Result = "pass" }
    }
}

# Browser tests can leave Edge processes behind. If they survive into the next
# step, the new instance competes for GPU and port, which makes frame-rate
# assertions flaky (saw 0 fps and 30 fps this way). Kill them between steps.
function Clear-Browsers {
    Get-Process msedge -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like "*\Edge\*" } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
}

# 1. Source encoding health (fastest; catches silent mojibake early)
Step "source encoding" { & $py "tools\check_sources.py" }

# 2. Experiment catalog vs docs
Step "experiment catalog" { & $py "tools\check_experiments.py" --md }

# 3. Unit tests
Step "unit: zip / scene / circuit" { & $node "test\run_tests.mjs" }

# 3b. Kinematics unit tests (analytic-solution based)
Step "unit: kinematics" { & $node "test\kinematics_tests.mjs" }

# 3b2. Pendulum unit tests
Step "unit: pendulum" { & $node "test\pendulum_tests.mjs" }

# 3b4. Wire branch / straight wire unit tests
Step "unit: wires" { & $node "test\wire_tests.mjs" }

Step "unit: 1.2.1 elasticity/conveyor angle/circle/arc" { & $node "test\v121_tests.mjs" }

Step "unit: 1.3.0 scale/energy/ground/tracks" { & $node "test\v130_tests.mjs" }

# 4. zip cross-implementation
Step "zip interop (python zipfile)" { & $py "test\zip_interop.py" }

# 5. Real browser acceptance (M0: circuit engine, high-DPI, touch, offline)
Clear-Browsers
Step "M0 acceptance (real Edge + CDP)" { & $node "test\acceptance.mjs" }

# 6. Real browser acceptance (M1: undo, kinematics, graphs, records)
Clear-Browsers
Step "M1 acceptance (real Edge + CDP)" { & $node "test\acceptance_m1.mjs" }

# 7. Real browser acceptance (M2-1: U-I graph, E/r fit, textbook apparatus)
Clear-Browsers
Step "M2 acceptance (real Edge + CDP)" { & $node "test\acceptance_m2.mjs" }

# 8. Real browser acceptance (M2-2: pendulum + stopwatch)
Clear-Browsers
Step "pendulum acceptance (real Edge + CDP)" { & $node "test\acceptance_pendulum.mjs" }

# 10. Real browser acceptance (UI refactor: PS-style layout, pan, conveyor, point light)
Clear-Browsers
Step "UI acceptance (real Edge + CDP)" { & $node "test\acceptance_ui.mjs" }

# 11. Real browser acceptance (E4: capacitor charge/discharge)
Clear-Browsers
Step "E4 RC acceptance (real Edge + CDP)" { & $node "test\acceptance_rc.mjs" }

# 12. Real browser acceptance (E14: terminal voltage vs external resistance)
Clear-Browsers
Step "E14 acceptance (real Edge + CDP)" { & $node "test\acceptance_e14.mjs" }

# 13. Real browser acceptance (L8: pendulum period factors, T2-L fit for g)
Clear-Browsers
Step "L8 acceptance (real Edge + CDP)" { & $node "test\acceptance_l8.mjs" }

# 15. Real browser acceptance (L6: momentum conservation)
Clear-Browsers
Step "L6 acceptance (real Edge + CDP)" { & $node "test\acceptance_l6.mjs" }

# 16. Real browser acceptance (L2: Newton's second law)
Clear-Browsers
Step "L2 acceptance (real Edge + CDP)" { & $node "test\acceptance_l2.mjs" }
Clear-Browsers

Step "optics/force acceptance (real Edge + CDP)" { & $node "test\acceptance_optics_force.mjs" }
Clear-Browsers

Step "1.1.0 feature acceptance (real Edge + CDP)" { & $node "test\acceptance_110.mjs" }
Clear-Browsers

Step "1.2.1 feature acceptance (real Edge + CDP)" { & $node "test\acceptance_121.mjs" }
Clear-Browsers

Step "1.3.0 feature acceptance (real Edge + CDP)" { & $node "test\acceptance_130.mjs" }
Clear-Browsers

Write-Host ""
Write-Host ("=" * 60) -ForegroundColor DarkGray
$results | Format-Table -AutoSize

if ($failed.Count -gt 0) {
    Write-Host "FAILED: $($failed.Count) step(s)" -ForegroundColor Red
    $failed | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}

Write-Host "ALL PASSED" -ForegroundColor Green
exit 0
