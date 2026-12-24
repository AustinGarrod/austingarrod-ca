# Embedded in the helper. Only display data passes through the private stdin pipe.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$inputStream = [IO.StreamReader]::new([Console]::OpenStandardInput())
$start = $inputStream.ReadLine() | ConvertFrom-Json
$png = [IO.MemoryStream]::new([Convert]::FromBase64String($start.qr))
$source = [Drawing.Bitmap]::new($png)
$form = [Windows.Forms.Form]::new()
$form.Text = 'Agent Inbox'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.BackColor = [Drawing.Color]::White
$form.AutoScaleMode = 'None'
$form.Font = [Drawing.Font]::new('Segoe UI', 16, [Drawing.GraphicsUnit]::Pixel)
$screen = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$available = [Math]::Min([Math]::Min($screen.Height - 88, $screen.Width - 420), 570)
$side = $source.Width * [Math]::Max(1, [Math]::Floor($available / $source.Width))
$height = [Math]::Max(396, $side + 28)
$left = $side + 52
$form.ClientSize = [Drawing.Size]::new(($left + 358), $height)
$ink = [Drawing.ColorTranslator]::FromHtml('#0b1c30')
$muted = [Drawing.ColorTranslator]::FromHtml('#45464d')
$teal = [Drawing.ColorTranslator]::FromHtml('#006a61')
$pale = [Drawing.ColorTranslator]::FromHtml('#eff4ff')

function Add-PairLabel($text, $y, $h, $size, $colour, $bold = $false) {
    $item = [Windows.Forms.Label]::new()
    $item.Text = $text
    $item.SetBounds($left, $y, 328, $h)
    $style = if ($bold) { [Drawing.FontStyle]::Bold } else { [Drawing.FontStyle]::Regular }
    $item.Font = [Drawing.Font]::new('Segoe UI', $size, $style, [Drawing.GraphicsUnit]::Pixel)
    $item.ForeColor = $colour
    $form.Controls.Add($item)
    return $item
}
function Add-PairButton($text, $x, $width) {
    $item = [Windows.Forms.Button]::new()
    $item.Text = $text
    $item.SetBounds($x, ($height - 74), $width, 46)
    $item.FlatStyle = 'Flat'
    $item.UseVisualStyleBackColor = $false
    $item.BackColor = [Drawing.Color]::White
    $form.Controls.Add($item)
    return $item
}

# Render complete QR modules and a quiet zone. No shell font, zoom or scrolling.
$bitmap = [Drawing.Bitmap]::new($side, $side)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$graphics.InterpolationMode = 'NearestNeighbor'
$graphics.PixelOffsetMode = 'Half'
$graphics.DrawImage($source, 0, 0, [int]$side, [int]$side)
$graphics.Dispose()
$source.Dispose()
$png.Dispose()
$picture = [Windows.Forms.PictureBox]::new()
$picture.SetBounds(14, (($height - $side) / 2), $side, $side)
$picture.Image = $bitmap
$picture.AccessibleName = 'Private pairing QR code'
$form.Controls.Add($picture)
$number = Add-PairLabel '' 0 $height 54 $ink $true
$number.SetBounds(0, 0, ($left - 32), $height)
$number.TextAlign = 'MiddleCenter'
$number.BackColor = $pale
$number.Hide()
$agent = Add-PairLabel $start.label 30 30 16 $teal $true
$title = Add-PairLabel 'Scan with your phone' 72 76 27 $ink $true
$details = Add-PairLabel 'Open the QR code in the browser where you use Agent Inbox. Verify with your passkey, then check the number on both screens.' 151 126 17 $muted
$status = Add-PairLabel 'Keep this QR code private.' ($height - 122) 48 15 $teal
$match = Add-PairButton 'Numbers match' $left 182
$match.BackColor = [Drawing.Color]::Black
$match.ForeColor = [Drawing.Color]::White
$match.Hide()
$cancel = Add-PairButton 'Cancel' ($left + 196) 124
$cancel.Add_Click({ $form.Close() })
$form.CancelButton = $cancel
$match.Add_Click({
    $match.Enabled = $false
    $cancel.Enabled = $false
    $status.Text = 'Finishing pairing...'
    [Console]::WriteLine('match')
})
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 120
$script:nextLine = $inputStream.ReadLineAsync()
function Show-PairState($message) {
    $picture.Hide()
    $number.Show()
    if ($message.state -eq 'compare') {
        $number.Text = $message.number
        $title.Text = 'Do the numbers match?'
        $details.Text = 'Compare this number with the one on your phone. Only confirm if both screens match.'
        $status.Text = 'No typing needed.'
        $match.Show()
        return
    }
    $timer.Stop()
    $match.Hide()
    $cancel.Enabled = $true
    $cancel.Text = 'Close'
    $status.Text = ''
    if ($message.state -eq 'done') {
        $number.Text = 'Paired'
        $number.ForeColor = $teal
        $title.Text = 'Your browser is paired'
        $details.Text = 'Review the Agent Inbox hooks in each client and start a new session to use them. Your passkey is still required for every decision.'
    } else {
        $number.Text = 'Stopped'
        $title.Text = 'Pairing stopped'
        $details.Text = $message.reason
    }
}
$timer.Add_Tick({
    if ($picture.Visible) {
        $seconds = [Math]::Max(0, [Math]::Ceiling(($start.expires - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) / 1000))
        $status.Text = 'Private QR code  /  {0:m\:ss} remaining' -f [TimeSpan]::FromSeconds($seconds)
    }
    if ($script:nextLine.IsCompleted) {
        $line = $script:nextLine.Result
        if (!$line) { $form.Close(); return }
        Show-PairState ($line | ConvertFrom-Json)
        if ($timer.Enabled) { $script:nextLine = $inputStream.ReadLineAsync() }
    }
})
$form.Add_Shown({ $form.Activate(); [Console]::WriteLine('ready'); $timer.Start() })
try { [void]$form.ShowDialog() } finally {
    $timer.Dispose()
    $form.Dispose()
    $bitmap.Dispose()
    $inputStream.Dispose()
}
