<?php

declare(strict_types=1);

function binder_offer_state_file(string $name, string $mode = 'c+')
{
    $directory = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'austingarrod-binder-offers';
    if (is_link($directory) || (!is_dir($directory) && !@mkdir($directory, 0700) && !is_dir($directory))) {
        return false;
    }
    $file = $directory . DIRECTORY_SEPARATOR . $name;
    return is_link($file) || ($mode === 'r' && !is_file($file)) ? false : @fopen($file, $mode);
}
